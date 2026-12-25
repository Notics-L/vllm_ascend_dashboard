import { errorText, responseErrorText } from '../utils/requestError'
import { useMemo, useState } from 'react'
import { useQuery } from '@tanstack/react-query'
import { QueryFailure } from '../components/QueryFailure'
import { LoadingState } from '../components/LoadingFeedback'
import {
  Card,
  Table,
  Space,
  Typography,
  Tag,
  Button,
  Row,
  Col,
  Descriptions,
  Input,
  Select,
  Modal,
  Form,
  message,
  Tabs,
  Timeline,
  Tooltip,
  Empty,
  Popconfirm,
} from 'antd'
import {
  GithubOutlined,
  DockerOutlined,
  LinkOutlined,
  CopyOutlined,
  MergeOutlined,
  SwapOutlined,
  FileTextOutlined,
  SafetyCertificateOutlined,
  DownloadOutlined,
  EyeOutlined,
  DeleteOutlined,
  HistoryOutlined,
} from '@ant-design/icons'
import dayjs from 'dayjs'
import {
  getReleases,
  getMainVersions,
  getModelSupportMatrix,
  compareTags,
  generateVersionQualityReport,
  listVersionQualityReports,
  getVersionQualityReportHtml,
  deleteVersionQualityReport,
  getVersionQualityReportDownloadUrl,
  type ReleaseInfo,
  type ModelSupportEntry,
  type CommitInfo,
  type TagComparisonResult,
  type VersionQualityReportMeta,
} from '../services/projectDashboard'
import PROperations from '../components/PROperations'
import { useCurrentUser } from '../hooks/useCurrentUser'
import './ProjectBoard.css'

const { Text, Title } = Typography
const { Search } = Input

interface ModelSupportEntryWithKey extends ModelSupportEntry {
  key: string
}

function ProjectBoard() {
  const { data: currentUser } = useCurrentUser()
  const isAdmin = currentUser?.role === 'admin' || currentUser?.role === 'super_admin'

  const [activeTab, setActiveTab] = useState('releases')
  const releasesQuery = useQuery({
    queryKey: ['project-dashboard', 'releases', 'recommended'],
    queryFn: () => getReleases(true),
  })
  const releases = releasesQuery.data?.releases ?? []
  const versionsQuery = useQuery({
    queryKey: ['project-dashboard', 'versions', 'main'],
    queryFn: getMainVersions,
  })
  const mainVersions = versionsQuery.data
  const matrixQuery = useQuery({
    queryKey: ['project-dashboard', 'model-support-matrix'],
    queryFn: getModelSupportMatrix,
    enabled: activeTab === 'models',
  })
  const featureColumns = matrixQuery.data?.featureColumns ?? []
  const modelMatrix = useMemo(() => (matrixQuery.data?.entries ?? []).map((entry, index) => ({
    ...entry, key: `${index}-${entry.model_name}`,
  })), [matrixQuery.data])
  const [modelSearchText, setModelSearchText] = useState('')
  const [modelSeriesFilter, setModelSeriesFilter] = useState<string[]>([])
  const [statusFilter, setStatusFilter] = useState<string[]>([])

  // Tag 对比状态
  const [compareForm] = Form.useForm()
  const [compareLoading, setCompareLoading] = useState(false)
  const [compareResult, setCompareResult] = useState<TagComparisonResult | null>(null)
  const tagsQuery = useQuery({
    queryKey: ['project-dashboard', 'releases', 'all'],
    queryFn: () => getReleases(false),
    enabled: activeTab === 'compare',
  })
  const availableTags = ['main', ...(tagsQuery.data?.releases ?? []).map(release => release.version)]

  // 版本质量评估报告状态
  const [reportGenerating, setReportGenerating] = useState(false)
  const [reportListVisible, setReportListVisible] = useState(false)
  const [reportList, setReportList] = useState<VersionQualityReportMeta[]>([])
  const [reportListLoading, setReportListLoading] = useState(false)
  const [reportPreviewVisible, setReportPreviewVisible] = useState(false)
  const [reportPreviewHtml, setReportPreviewHtml] = useState<string>('')
  const [reportPreviewMeta, setReportPreviewMeta] = useState<VersionQualityReportMeta | null>(null)
  const [reportPreviewLoading, setReportPreviewLoading] = useState(false)
  const [reportDeleting, setReportDeleting] = useState<string | null>(null)

  // 复制到剪贴板
  const copyToClipboard = async (text: string) => {
    try {
      await navigator.clipboard.writeText(text)
      message.success('已复制到剪贴板')
    } catch (error) {
      message.error('复制失败')
    }
  }

  // Tag 对比
  const handleCompareTags = async (values: { base_tag: string; head_tag: string }) => {
    setCompareLoading(true)
    try {
      const result = await compareTags(values.base_tag, values.head_tag)
      setCompareResult(result)
      // 滚动到结果区域
      setTimeout(() => {
        document.getElementById('compare-result')?.scrollIntoView({ behavior: 'smooth', block: 'start' })
      }, 100)
    } catch (error) {
      message.error('对比 Tag 失败：' + (responseErrorText(error) || errorText(error)))
    } finally {
      setCompareLoading(false)
    }
  }

  // 生成版本质量评估报告
  const handleGenerateReport = async (forceRegenerate: boolean = false) => {
    if (!compareResult) {
      message.warning('请先进行 Tag 对比')
      return
    }
    setReportGenerating(true)
    try {
      const result = await generateVersionQualityReport(
        compareResult.base_tag,
        compareResult.head_tag,
        forceRegenerate
      )
      message.success('版本质量评估报告生成成功！')
      // 自动打开预览
      await handlePreviewReport(result.report.report_id)
    } catch (error) {
      message.error('生成报告失败：' + (responseErrorText(error) || errorText(error)))
    } finally {
      setReportGenerating(false)
    }
  }

  // 加载报告列表
  const handleLoadReportList = async () => {
    setReportListLoading(true)
    try {
      const data = await listVersionQualityReports()
      setReportList(data.reports)
    } catch (error) {
      message.error('加载报告列表失败：' + (responseErrorText(error) || errorText(error)))
    } finally {
      setReportListLoading(false)
    }
  }

  // 预览报告
  const handlePreviewReport = async (reportId: string) => {
    setReportPreviewLoading(true)
    setReportPreviewVisible(true)
    try {
      const data = await getVersionQualityReportHtml(reportId)
      setReportPreviewHtml(data.html)
      setReportPreviewMeta(data.meta)
    } catch (error) {
      message.error('加载报告失败：' + (responseErrorText(error) || errorText(error)))
      setReportPreviewVisible(false)
    } finally {
      setReportPreviewLoading(false)
    }
  }

  // 删除报告
  const handleDeleteReport = async (reportId: string) => {
    setReportDeleting(reportId)
    try {
      await deleteVersionQualityReport(reportId)
      message.success('报告已删除')
      await handleLoadReportList()
    } catch (error) {
      message.error('删除失败：' + (responseErrorText(error) || errorText(error)))
    } finally {
      setReportDeleting(null)
    }
  }

  // 下载报告（触发浏览器下载）
  const handleDownloadReport = (reportId: string, baseTag?: string, headTag?: string) => {
    const url = getVersionQualityReportDownloadUrl(reportId)
    const token = localStorage.getItem('access_token')
    // 使用 fetch 下载（带 token）
    fetch(url, {
      headers: { 'Authorization': `Bearer ${token}` },
    })
      .then(res => {
        if (!res.ok) throw new Error('下载失败')
        return res.blob()
      })
      .then(blob => {
        const blobUrl = window.URL.createObjectURL(blob)
        const a = document.createElement('a')
        a.href = blobUrl
        a.download = `version_quality_${baseTag || 'base'}_to_${headTag || 'head'}.html`
        document.body.appendChild(a)
        a.click()
        document.body.removeChild(a)
        // 延迟撤销以兼容 Firefox 下载管理器
        setTimeout(() => window.URL.revokeObjectURL(blobUrl), 1000)
      })
      .catch(error => {
        message.error('下载失败：' + error.message)
      })
  }

  // 处理 PR 操作（已在 PROperations 组件中实现）

  // 模型矩阵表格列（只读）
  const modelColumns = [
    {
      title: '模型名称',
      dataIndex: 'model_name',
      key: 'model_name',
      width: 200,
      sorter: (a: ModelSupportEntryWithKey, b: ModelSupportEntryWithKey) => a.model_name.localeCompare(b.model_name),
    },
    {
      title: '系列',
      dataIndex: 'series',
      key: 'series',
      width: 150,
      filters: Array.from(new Set(modelMatrix.map(m => m.series))).map(s => ({ text: s, value: s })),
      filteredValue: modelSeriesFilter.length > 0 ? modelSeriesFilter : null,
      onFilter: (value: boolean | React.Key, record: ModelSupportEntryWithKey) => record.series === value,
    },
    {
      title: '支持状态',
      dataIndex: 'support',
      key: 'support',
      width: 120,
      filters: [
        { text: '✅ 支持', value: 'supported' },
        { text: '🔵 实验中', value: 'experimental' },
        { text: '❌ 不支持', value: 'not_supported' },
        { text: '🟡 未测试', value: 'untested' },
      ],
      filteredValue: statusFilter.length > 0 ? statusFilter : null,
      onFilter: (value: boolean | React.Key, record: ModelSupportEntryWithKey) => record.support === value,
      render: (support: string) => {
        const statusConfig: Record<string, { color: string; text: string; icon: string }> = {
          supported: { color: 'green', text: '支持', icon: '✅' },
          experimental: { color: 'orange', text: '实验中', icon: '🔵' },
          not_supported: { color: 'red', text: '不支持', icon: '❌' },
          untested: { color: 'default', text: '未测试', icon: '🟡' },
        }
        const config = statusConfig[support] || statusConfig.supported
        return <Tag color={config.color}>{config.icon} {config.text}</Tag>
      },
    },
    {
      title: '支持硬件',
      dataIndex: 'supported_hardware',
      key: 'supported_hardware',
      width: 120,
      render: (hardware: string | null) => hardware || '-',
    },
    {
      title: '权重格式',
      dataIndex: 'weight_format',
      key: 'weight_format',
      width: 180,
      render: (format: string | null) => {
        if (!format) return '-'
        const formats = format.split('/').filter(Boolean)
        return formats.map(f => (
          <Tag key={f} color="blue" style={{ marginRight: 4, marginBottom: 4 }}>{f}</Tag>
        ))
      },
    },
    {
      title: 'KV Cache',
      dataIndex: 'kv_cache_type',
      key: 'kv_cache_type',
      width: 150,
      render: (cache: string | null) => {
        if (!cache) return '-'
        const caches = cache.split('/').filter(Boolean)
        return caches.map(c => (
          <Tag key={c} color="green" style={{ marginRight: 4, marginBottom: 4 }}>{c}</Tag>
        ))
      },
    },
    // 动态生成特性列（只读）
    ...featureColumns.map(col => ({
      title: col.title,
      dataIndex: col.key,
      key: col.key,
      width: col.width,
      render: (value: unknown) => {
        if (col.type === 'toggle') {
          return value ? '✅' : value === false ? '❌' : '-'
        } else if (col.type === 'multiSelect') {
          return value || '-'
        } else if (col.type === 'input') {
          return value || '-'
        }
        return '-'
      },
    })),
    {
      title: '文档',
      key: 'doc_link',
      dataIndex: 'doc_link',
      width: 100,
      render: (link: string | null) => {
        if (!link) return <Text type="secondary">-</Text>
        return (
          <Button
            type="link"
            size="small"
            href={link}
            target="_blank"
            rel="noopener noreferrer"
            icon={<LinkOutlined />}
          >
            官方教程
          </Button>
        )
      },
    },
    {
      title: '备注',
      dataIndex: 'note',
      key: 'note',
      width: 200,
      ellipsis: true,
      render: (note: string | null) => note || '-',
    },
  ]

  // 按搜索文本过滤模型矩阵
  const filteredModelMatrix = modelMatrix.filter(model => {
    const matchesSearch = model.model_name.toLowerCase().includes(modelSearchText.toLowerCase()) ||
                         model.series.toLowerCase().includes(modelSearchText.toLowerCase())
    return matchesSearch
  })

  // 发布版本表格列
  const releaseColumns = [
    {
      title: '版本',
      dataIndex: 'version',
      key: 'version',
      width: 250,
      sorter: (a: ReleaseInfo, b: ReleaseInfo) => a.version.localeCompare(b.version),
      render: (version: string, record: ReleaseInfo) => (
        <Space>
          <Text strong>{version}</Text>
          {!record.is_stable && <Tag color="orange">预发布版本</Tag>}
          {record.is_stable && <Tag color="green">稳定版</Tag>}
        </Space>
      ),
    },
    {
      title: '发布时间',
      dataIndex: 'published_at',
      key: 'published_at',
      width: 180,
      sorter: (a: ReleaseInfo, b: ReleaseInfo) => new Date(a.published_at).getTime() - new Date(b.published_at).getTime(),
      render: (date: string) => dayjs(date).format('YYYY-MM-DD HH:mm'),
    },
    {
      title: 'Docker 拉取命令',
      key: 'docker_commands',
      render: (_: unknown, record: ReleaseInfo) => (
        <Space direction="vertical" size="small" style={{ width: '100%' }}>
          {Object.entries(record.docker_commands).map(([mirror, cmd]) => (
            <Space key={mirror} style={{ width: '100%' }}>
              <Tag color="blue">{mirror}</Tag>
              <Text code style={{ flex: 1, fontSize: 12 }}>{cmd}</Text>
              <Button
                type="text"
                size="small"
                icon={<CopyOutlined />}
                onClick={() => copyToClipboard(cmd)}
              />
            </Space>
          ))}
        </Space>
      ),
    },
  ]

  return (
    <div className="stripe-project-page">
      {/* 页面标题 */}
      <div className="stripe-page-header">
        <Title level={3} className="stripe-page-title">
          <GithubOutlined className="stripe-page-icon" />
          项目看板
        </Title>
        <Text className="stripe-page-description">
          vLLM Ascend 项目信息总览
        </Text>
      </div>

      <Tabs
        className="workspace-tabs"
        activeKey={activeTab}
        onChange={setActiveTab}
        items={[
          {
            key: 'releases',
            label: (
              <Space>
                <DockerOutlined />
                发布版本与镜像
              </Space>
            ),
            children: (
              <Row gutter={[16, 16]}>
                {/* 主分支版本 */}
                <Col span={24}>
                  <Card
                    title="主分支 vLLM 版本"
                    loading={versionsQuery.isLoading}
                  >
                    {versionsQuery.isError && (
                      <QueryFailure subject="主分支版本" error={versionsQuery.error} retrying={versionsQuery.isFetching} onRetry={versionsQuery.refetch} hasData={!!mainVersions} />
                    )}
                    {mainVersions && (
                      <Descriptions layout="vertical" size="small" column={{ xs: 1, sm: 1, md: 4, lg: 4, xl: 4, xxl: 4 }}>
                        <Descriptions.Item label="vLLM 版本">
                          <Tag color="blue">{mainVersions.vllm_version === 'Unknown' ? '-' : mainVersions.vllm_version}</Tag>
                        </Descriptions.Item>
                        <Descriptions.Item label="vLLM Commit" span={{ xs: 1, sm: 1, md: 2 }}>
                          <Tag className="project-commit">{mainVersions.vllm_commit || '-'}</Tag>
                        </Descriptions.Item>
                        <Descriptions.Item label="最后更新">
                          <span className="project-num">{dayjs(mainVersions.updated_at).format('YYYY-MM-DD HH:mm')}</span>
                        </Descriptions.Item>
                      </Descriptions>
                    )}
                  </Card>
                </Col>

                {/* 发布版本表格 */}
                <Col span={24}>
                  <Card 
                    title="推荐版本"
                    className="workspace-wrap-head"
                    extra={<Text type="secondary" style={{ fontSize: 12 }}>显示最新 1 个稳定版 + 1 个预发布版本</Text>}
                  >
                    {releasesQuery.isError && (
                      <QueryFailure subject="推荐版本" error={releasesQuery.error} retrying={releasesQuery.isFetching} onRetry={releasesQuery.refetch} hasData={!!releasesQuery.data} />
                    )}
                    {(!releasesQuery.isError || releasesQuery.data) && <Table
                      columns={releaseColumns}
                      dataSource={releases}
                      loading={releasesQuery.isLoading}
                      locale={{ emptyText: releasesQuery.isLoading ? null : (
                        <Empty image={Empty.PRESENTED_IMAGE_SIMPLE}
                          description={isAdmin ? '暂无推荐版本，请在项目看板配置中检查 Git 仓库缓存' : '暂无推荐版本'} />
                      ) }}
                      rowKey="version"
                      pagination={false}
                      scroll={releases.length ? { x: 880 } : undefined}
                    />}
                  </Card>
                </Col>
              </Row>
            ),
          },
          {
            key: 'models',
            label: (
              <Space>
                <FileTextOutlined />
                模型支持矩阵
              </Space>
            ),
            children: (
              <Card>
                <div className="project-toolbar">
                  <Search
                    placeholder="搜索模型..."
                    value={modelSearchText}
                    onChange={(e) => setModelSearchText(e.target.value)}
                    style={{ width: 300, maxWidth: '100%' }}
                    allowClear
                  />
                </div>
                {matrixQuery.isError && (
                  <QueryFailure subject="模型支持矩阵" error={matrixQuery.error} retrying={matrixQuery.isFetching} onRetry={matrixQuery.refetch} hasData={!!matrixQuery.data} />
                )}
                {(!matrixQuery.isError || matrixQuery.data) && <Table
                  columns={modelColumns}
                  dataSource={filteredModelMatrix}
                  loading={matrixQuery.isLoading}
                  pagination={{ pageSize: 20 }}
                  scroll={{ x: 800 }}
                  onChange={(_pagination, filters) => {
                    setModelSeriesFilter(Array.isArray(filters.series) ? filters.series.map(String) : [])
                    setStatusFilter(Array.isArray(filters.support) ? filters.support.map(String) : [])
                  }}
                />}
              </Card>
            ),
          },
          {
            key: 'compare',
            label: (
              <Space>
                <SwapOutlined />
                对比 Tag
              </Space>
            ),
            children: (
              <Card>
                {/* Tag 选择器 */}
                {tagsQuery.isError && (
                  <QueryFailure subject="版本标签" error={tagsQuery.error} retrying={tagsQuery.isFetching} onRetry={tagsQuery.refetch} hasData={!!tagsQuery.data} />
                )}
                <Form
                  form={compareForm}
                  layout="inline"
                  onFinish={handleCompareTags}
                  className="project-compare-form"
                >
                  <Form.Item
                    name="base_tag"
                    label="基准 Tag"
                    rules={[{ required: true, message: '请选择基准 Tag' }]}
                  >
                    <Select
                      style={{ width: 200 }}
                      options={availableTags.map(tag => ({ label: tag, value: tag }))}
                      loading={tagsQuery.isLoading}
                      showSearch
                      filterOption={(input, option) =>
                        (option?.label ?? '').toLowerCase().includes(input.toLowerCase())
                      }
                      placeholder="选择基准 Tag"
                    />
                  </Form.Item>
                  <Form.Item
                    name="head_tag"
                    label="目标 Tag"
                    rules={[{ required: true, message: '请选择目标 Tag' }]}
                  >
                    <Select
                      style={{ width: 200 }}
                      options={availableTags.map(tag => ({ label: tag, value: tag }))}
                      loading={tagsQuery.isLoading}
                      showSearch
                      filterOption={(input, option) =>
                        (option?.label ?? '').toLowerCase().includes(input.toLowerCase())
                      }
                      placeholder="选择目标 Tag"
                    />
                  </Form.Item>
                  <Form.Item>
                    <Button
                      type="primary"
                      htmlType="submit"
                      icon={<SwapOutlined />}
                      loading={compareLoading}
                    >
                      对比
                    </Button>
                  </Form.Item>
                </Form>

                {compareResult && (
                  <div id="compare-result">
                    <div className="project-compare-header">
                      <Title level={4} style={{ margin: 0 }}>
                        对比：{compareResult.base_tag} → {compareResult.head_tag}
                      </Title>
                      <Space wrap>
                        {isAdmin && (
                          <Tooltip title="基于对比数据调用大模型生成报告，预计耗时 30-60 秒">
                            <Button
                              type="primary"
                              icon={<SafetyCertificateOutlined />}
                              loading={reportGenerating}
                              onClick={() => handleGenerateReport(false)}
                            >
                              生成版本质量报告
                            </Button>
                          </Tooltip>
                        )}
                        <Button
                          icon={<HistoryOutlined />}
                          onClick={() => { setReportListVisible(true); handleLoadReportList() }}
                        >
                          历史报告
                        </Button>
                      </Space>
                    </div>
                    <Descriptions bordered column={{ xs: 1, sm: 2, md: 4 }} style={{ marginBottom: 20 }}>
                      <Descriptions.Item label="总提交数">
                        <span className="project-num">{compareResult.total_commits}</span>
                      </Descriptions.Item>
                      <Descriptions.Item label="Bug 修复">
                        <Tag color="red">{compareResult.summary.BugFix}</Tag>
                      </Descriptions.Item>
                      <Descriptions.Item label="新功能">
                        <Tag color="green">{compareResult.summary.Feature}</Tag>
                      </Descriptions.Item>
                      <Descriptions.Item label="性能优化">
                        <Tag color="blue">{compareResult.summary.Performance}</Tag>
                      </Descriptions.Item>
                      <Descriptions.Item label="代码重构">
                        <Tag color="purple">{compareResult.summary.Refactor}</Tag>
                      </Descriptions.Item>
                      <Descriptions.Item label="文档">
                        <Tag color="orange">{compareResult.summary.Doc}</Tag>
                      </Descriptions.Item>
                      <Descriptions.Item label="测试">
                        <Tag color="gold">{compareResult.summary.Test}</Tag>
                      </Descriptions.Item>
                      <Descriptions.Item label="CI/CD">
                        <Tag color="cyan">{compareResult.summary.CI}</Tag>
                      </Descriptions.Item>
                      <Descriptions.Item label="其他">
                        <Tag color="default">{compareResult.summary.Misc}</Tag>
                      </Descriptions.Item>
                    </Descriptions>

                    <Tabs
                      items={[
                        {
                          key: 'bugfixes',
                          label: `Bug 修复 (${compareResult.bug_fixes.length})`,
                          children: (
                            <Timeline
                              items={compareResult.bug_fixes.map((commit: CommitInfo) => ({
                                key: commit.sha,
                                color: 'red',
                                children: (
                                  <div>
                                    <Text strong>{commit.title}</Text>
                                    <br />
                                    <Text type="secondary" style={{ fontSize: 12 }}>
                                      {commit.author} • {dayjs(commit.date).format('YYYY-MM-DD')}
                                      {commit.pr_number && (
                                        <>
                                          {' '}• PR#{' '}
                                          <a
                                            href={`https://github.com/vllm-project/vllm-ascend/pull/${commit.pr_number}`}
                                            target="_blank"
                                            rel="noopener noreferrer"
                                          >
                                            {commit.pr_number}
                                          </a>
                                        </>
                                      )}
                                    </Text>
                                  </div>
                                ),
                              }))}
                            />
                          ),
                        },
                        {
                          key: 'features',
                          label: `新功能 (${compareResult.features.length})`,
                          children: (
                            <Timeline
                              items={compareResult.features.map((commit: CommitInfo) => ({
                                key: commit.sha,
                                color: 'green',
                                children: (
                                  <div>
                                    <Text strong>{commit.title}</Text>
                                    <br />
                                    <Text type="secondary" style={{ fontSize: 12 }}>
                                      {commit.author} • {dayjs(commit.date).format('YYYY-MM-DD')}
                                      {commit.pr_number && (
                                        <>
                                          {' '}• PR#{' '}
                                          <a
                                            href={`https://github.com/vllm-project/vllm-ascend/pull/${commit.pr_number}`}
                                            target="_blank"
                                            rel="noopener noreferrer"
                                          >
                                            {commit.pr_number}
                                          </a>
                                        </>
                                      )}
                                    </Text>
                                  </div>
                                ),
                              }))}
                            />
                          ),
                        },
                        {
                          key: 'performance',
                          label: `性能优化 (${compareResult.performance_improvements.length})`,
                          children: (
                            <Timeline
                              items={compareResult.performance_improvements.map((commit: CommitInfo) => ({
                                key: commit.sha,
                                color: 'blue',
                                children: (
                                  <div>
                                    <Text strong>{commit.title}</Text>
                                    <br />
                                    <Text type="secondary" style={{ fontSize: 12 }}>
                                      {commit.author} • {dayjs(commit.date).format('YYYY-MM-DD')}
                                      {commit.pr_number && (
                                        <>
                                          {' '}• PR#{' '}
                                          <a
                                            href={`https://github.com/vllm-project/vllm-ascend/pull/${commit.pr_number}`}
                                            target="_blank"
                                            rel="noopener noreferrer"
                                          >
                                            {commit.pr_number}
                                          </a>
                                        </>
                                      )}
                                    </Text>
                                  </div>
                                ),
                              }))}
                            />
                          ),
                        },
                        {
                          key: 'refactors',
                          label: `代码重构 (${compareResult.refactors.length})`,
                          children: (
                            <Timeline
                              items={compareResult.refactors.map((commit: CommitInfo) => ({
                                key: commit.sha,
                                color: 'purple',
                                children: (
                                  <div>
                                    <Text strong>{commit.title}</Text>
                                    <br />
                                    <Text type="secondary" style={{ fontSize: 12 }}>
                                      {commit.author} • {dayjs(commit.date).format('YYYY-MM-DD')}
                                      {commit.pr_number && (
                                        <>
                                          {' '}• PR#{' '}
                                          <a
                                            href={`https://github.com/vllm-project/vllm-ascend/pull/${commit.pr_number}`}
                                            target="_blank"
                                            rel="noopener noreferrer"
                                          >
                                            {commit.pr_number}
                                          </a>
                                        </>
                                      )}
                                    </Text>
                                  </div>
                                ),
                              }))}
                            />
                          ),
                        },
                        {
                          key: 'docs',
                          label: `文档 (${compareResult.docs.length})`,
                          children: (
                            <Timeline
                              items={compareResult.docs.map((commit: CommitInfo) => ({
                                key: commit.sha,
                                color: 'orange',
                                children: (
                                  <div>
                                    <Text strong>{commit.title}</Text>
                                    <br />
                                    <Text type="secondary" style={{ fontSize: 12 }}>
                                      {commit.author} • {dayjs(commit.date).format('YYYY-MM-DD')}
                                      {commit.pr_number && (
                                        <>
                                          {' '}• PR#{' '}
                                          <a
                                            href={`https://github.com/vllm-project/vllm-ascend/pull/${commit.pr_number}`}
                                            target="_blank"
                                            rel="noopener noreferrer"
                                          >
                                            {commit.pr_number}
                                          </a>
                                        </>
                                      )}
                                    </Text>
                                  </div>
                                ),
                              }))}
                            />
                          ),
                        },
                        {
                          key: 'tests',
                          label: `测试 (${compareResult.tests.length})`,
                          children: (
                            <Timeline
                              items={compareResult.tests.map((commit: CommitInfo) => ({
                                key: commit.sha,
                                color: 'gold',
                                children: (
                                  <div>
                                    <Text strong>{commit.title}</Text>
                                    <br />
                                    <Text type="secondary" style={{ fontSize: 12 }}>
                                      {commit.author} • {dayjs(commit.date).format('YYYY-MM-DD')}
                                      {commit.pr_number && (
                                        <>
                                          {' '}• PR#{' '}
                                          <a
                                            href={`https://github.com/vllm-project/vllm-ascend/pull/${commit.pr_number}`}
                                            target="_blank"
                                            rel="noopener noreferrer"
                                          >
                                            {commit.pr_number}
                                          </a>
                                        </>
                                      )}
                                    </Text>
                                  </div>
                                ),
                              }))}
                            />
                          ),
                        },
                        {
                          key: 'ci',
                          label: `CI/CD (${compareResult.ci_changes.length})`,
                          children: (
                            <Timeline
                              items={compareResult.ci_changes.map((commit: CommitInfo) => ({
                                key: commit.sha,
                                color: 'cyan',
                                children: (
                                  <div>
                                    <Text strong>{commit.title}</Text>
                                    <br />
                                    <Text type="secondary" style={{ fontSize: 12 }}>
                                      {commit.author} • {dayjs(commit.date).format('YYYY-MM-DD')}
                                      {commit.pr_number && (
                                        <>
                                          {' '}• PR#{' '}
                                          <a
                                            href={`https://github.com/vllm-project/vllm-ascend/pull/${commit.pr_number}`}
                                            target="_blank"
                                            rel="noopener noreferrer"
                                          >
                                            {commit.pr_number}
                                          </a>
                                        </>
                                      )}
                                    </Text>
                                  </div>
                                ),
                              }))}
                            />
                          ),
                        },
                        {
                          key: 'misc',
                          label: `其他 (${compareResult.misc.length})`,
                          children: (
                            <Timeline
                              items={compareResult.misc.map((commit: CommitInfo) => ({
                                key: commit.sha,
                                color: 'default',
                                children: (
                                  <div>
                                    <Text strong>{commit.title}</Text>
                                    <br />
                                    <Text type="secondary" style={{ fontSize: 12 }}>
                                      {commit.author} • {dayjs(commit.date).format('YYYY-MM-DD')}
                                      {commit.pr_number && (
                                        <>
                                          {' '}• PR#{' '}
                                          <a
                                            href={`https://github.com/vllm-project/vllm-ascend/pull/${commit.pr_number}`}
                                            target="_blank"
                                            rel="noopener noreferrer"
                                          >
                                            {commit.pr_number}
                                          </a>
                                        </>
                                      )}
                                    </Text>
                                  </div>
                                ),
                              }))}
                            />
                          ),
                        },
                        {
                          key: 'all',
                          label: `所有提交 (${compareResult.commits.length})`,
                          children: (
                            <Timeline
                              items={compareResult.commits.map((commit: CommitInfo) => ({
                                key: commit.sha,
                                children: (
                                  <div>
                                    <Space>
                                      <Tag color={
                                        commit.category === 'BugFix' ? 'red' :
                                        commit.category === 'Feature' ? 'green' :
                                        commit.category === 'Performance' ? 'blue' :
                                        commit.category === 'Refactor' ? 'purple' :
                                        commit.category === 'Doc' ? 'orange' :
                                        commit.category === 'Test' ? 'gold' :
                                        commit.category === 'CI' ? 'cyan' : 'default'
                                      }>
                                        {commit.category === 'BugFix' ? 'Bug 修复' :
                                         commit.category === 'Feature' ? '新功能' :
                                         commit.category === 'Performance' ? '性能优化' :
                                         commit.category === 'Refactor' ? '代码重构' :
                                         commit.category === 'Doc' ? '文档' :
                                         commit.category === 'Test' ? '测试' :
                                         commit.category === 'CI' ? 'CI/CD' : '其他'}
                                      </Tag>
                                      <Text strong>{commit.title}</Text>
                                    </Space>
                                    <br />
                                    <Text type="secondary" style={{ fontSize: 12 }}>
                                      {commit.author} • {dayjs(commit.date).format('YYYY-MM-DD')}
                                      {commit.pr_number && (
                                        <>
                                          {' '}• PR#{' '}
                                          <a
                                            href={`https://github.com/vllm-project/vllm-ascend/pull/${commit.pr_number}`}
                                            target="_blank"
                                            rel="noopener noreferrer"
                                          >
                                            {commit.pr_number}
                                          </a>
                                        </>
                                      )}
                                    </Text>
                                  </div>
                                ),
                              }))}
                            />
                          ),
                        },
                      ]}
                    />
                  </div>
                )}
              </Card>
            ),
          },
          ...(isAdmin ? [{
            key: 'pr-actions',
            label: (
              <Space>
                <MergeOutlined />
                PR 操作
              </Space>
            ),
            children: (
              <PROperations isAdmin={isAdmin} />
            ),
          }] : []),
        ]}
      />

      {/* 版本质量报告预览弹窗 */}
      <Modal
        title={
          reportPreviewMeta
            ? `版本质量评估报告：${reportPreviewMeta.base_tag} → ${reportPreviewMeta.head_tag}`
            : '版本质量评估报告'
        }
        open={reportPreviewVisible}
        onCancel={() => { setReportPreviewVisible(false); setReportPreviewHtml(''); setReportPreviewMeta(null) }}
        footer={
          <Space>
            <Button onClick={() => { setReportPreviewVisible(false); setReportPreviewHtml(''); setReportPreviewMeta(null) }}>
              关闭
            </Button>
            {reportPreviewMeta && (
              <Button
                type="primary"
                icon={<DownloadOutlined />}
                onClick={() => handleDownloadReport(reportPreviewMeta.report_id, reportPreviewMeta.base_tag, reportPreviewMeta.head_tag)}
              >
                下载 HTML
              </Button>
            )}
          </Space>
        }
        width="90%"
        style={{ top: 20 }}
        styles={{ body: { height: '75vh', overflow: 'hidden', padding: 0 } }}
      >
        {reportPreviewLoading ? (
          <div className="project-modal-center">
            <LoadingState label="正在加载报告…" />
          </div>
        ) : reportPreviewHtml ? (
          <iframe
            srcDoc={reportPreviewHtml}
            sandbox=""
            style={{ width: '100%', height: '100%', border: 'none' }}
            title="版本质量评估报告"
          />
        ) : (
          <div className="project-modal-center">
            <Empty image={Empty.PRESENTED_IMAGE_SIMPLE} description="报告内容为空" />
          </div>
        )}
      </Modal>

      {/* 版本质量报告历史列表弹窗 */}
      <Modal
        title="版本质量评估报告历史"
        open={reportListVisible}
        onCancel={() => setReportListVisible(false)}
        footer={<Button onClick={() => setReportListVisible(false)}>关闭</Button>}
        width={900}
      >
        <Table
          dataSource={reportList}
          loading={reportListLoading}
          rowKey="report_id"
          size="small"
          pagination={{ pageSize: 10 }}
          columns={[
            {
              title: '版本对比',
              key: 'tags',
              render: (_: unknown, record: VersionQualityReportMeta) => (
                <Text strong style={{ fontSize: 12 }}>
                  {record.base_tag} → {record.head_tag}
                </Text>
              ),
            },
            {
              title: '生成时间',
              dataIndex: 'generated_at',
              key: 'generated_at',
              width: 160,
              className: 'project-num',
              render: (at: string) => at ? dayjs(at).format('YYYY-MM-DD HH:mm') : '-',
            },
            {
              title: '关键指标',
              key: 'metrics',
              width: 220,
              render: (_: unknown, record: VersionQualityReportMeta) => (
                <Space size={4} wrap>
                  <Tag color="blue">提交 {record.total_commits}</Tag>
                  <Tag color="red">Bug {record.open_bugs}</Tag>
                  <Tag color="green">PR {record.merged_prs}</Tag>
                </Space>
              ),
            },
            {
              title: '模型',
              dataIndex: 'llm_model',
              key: 'llm_model',
              width: 140,
              ellipsis: true,
              render: (m: string | null) => m ? <Tag>{m}</Tag> : '-',
            },
            {
              title: '操作',
              key: 'action',
              width: 180,
              render: (_: unknown, record: VersionQualityReportMeta) => (
                <Space size="small">
                  <Button
                    type="link"
                    size="small"
                    icon={<EyeOutlined />}
                    onClick={() => handlePreviewReport(record.report_id)}
                  >
                    预览
                  </Button>
                  <Button
                    type="link"
                    size="small"
                    icon={<DownloadOutlined />}
                    onClick={() => handleDownloadReport(record.report_id, record.base_tag, record.head_tag)}
                  >
                    下载
                  </Button>
                  {isAdmin && (
                    <Popconfirm
                      title="确定删除此报告？"
                      onConfirm={() => handleDeleteReport(record.report_id)}
                      okText="删除"
                      cancelText="取消"
                      okButtonProps={{ danger: true }}
                    >
                      <Button
                        type="link"
                        size="small"
                        danger
                        icon={<DeleteOutlined />}
                        loading={reportDeleting === record.report_id}
                      >
                        删除
                      </Button>
                    </Popconfirm>
                  )}
                </Space>
              ),
            },
          ]}
        />
      </Modal>
    </div>
  )
}

export default ProjectBoard
