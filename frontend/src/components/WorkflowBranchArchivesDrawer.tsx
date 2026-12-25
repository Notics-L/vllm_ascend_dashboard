import { useMemo, useState } from 'react'
import {
  BranchesOutlined,
  ClockCircleOutlined,
  DeleteOutlined,
  ReloadOutlined,
  SearchOutlined,
  UserOutlined,
} from '@ant-design/icons'
import {
  Button,
  Card,
  Drawer,
  Empty,
  Input,
  Pagination,
  Popconfirm,
  Select,
  Space,
  Spin,
  Tag,
  Tooltip,
  Typography,
  message,
} from 'antd'
import {
  useDeleteWorkflowBranchArchive,
  useWorkflowBranchArchives,
} from '../hooks/useCI'
import type {
  WorkflowBranchArchiveItem,
  WorkflowBranchArchiveRecord,
} from '../services/ci'
import { formatTimezone } from '../utils/timezone'

const { Text } = Typography

interface WorkflowBranchArchivesDrawerProps {
  open: boolean
  onClose: () => void
}

function getItemHealthTone(item: WorkflowBranchArchiveItem): 'success' | 'failure' | 'running' | 'neutral' {
  if (item.conclusion === 'success') return 'success'
  if (item.conclusion === 'skipped' || item.conclusion === 'neutral') return 'neutral'
  if (item.status !== 'completed' && item.status !== 'success') return 'running'
  return 'failure'
}

function getArchiveAccentClass(record: WorkflowBranchArchiveRecord): string {
  if (record.failure_workflows > 0) return 'ci-branch-card--failure'
  if (record.running_workflows > 0) return 'ci-branch-card--running'
  if (record.success_workflows > 0) return 'ci-branch-card--success'
  return 'ci-branch-card--neutral'
}

function renderItemStateTag(item: WorkflowBranchArchiveItem) {
  if (item.status !== 'completed') {
    const color = item.status === 'in_progress'
      ? 'processing'
      : item.status === 'queued' || item.status === 'waiting'
        ? 'warning'
        : 'default'
    return <Tag color={color} style={{ marginInlineEnd: 0 }}>{item.status || '--'}</Tag>
  }
  const conclusion = item.conclusion
  const color = conclusion === 'success'
    ? 'success'
    : conclusion === 'failure' || conclusion === 'timed_out'
      ? 'error'
      : 'default'
  return <Tag color={color} style={{ marginInlineEnd: 0 }}>{conclusion || item.status || '--'}</Tag>
}

function renderItemCases(item: WorkflowBranchArchiveItem) {
  const cases = item.cases
  if (!cases) return null
  return (
    <Tooltip
      title={`总用例 ${cases.total}，成功 ${cases.success}，失败 ${cases.failure}，进行中 ${cases.in_progress}，跳过 ${cases.skipped}`}
    >
      <Space size={2} style={{ fontSize: 12, fontVariantNumeric: 'tabular-nums' }}>
        <span>{cases.total}</span>
        <span style={{ color: 'var(--status-success)' }}>/✓{cases.success}</span>
        {cases.failure > 0 && <span style={{ color: 'var(--status-danger)' }}>/✗{cases.failure}</span>}
        {cases.in_progress > 0 && <span style={{ color: 'var(--status-warning)' }}>/↻{cases.in_progress}</span>}
        {cases.skipped > 0 && <span style={{ color: 'var(--text-tertiary)' }}>/⊘{cases.skipped}</span>}
      </Space>
    </Tooltip>
  )
}

export default function WorkflowBranchArchivesDrawer({
  open,
  onClose,
}: WorkflowBranchArchivesDrawerProps) {
  const [branch, setBranch] = useState<string | undefined>(undefined)
  const [keyword, setKeyword] = useState<string>('')
  const [searchInput, setSearchInput] = useState<string>('')
  const [page, setPage] = useState(1)
  const [pageSize, setPageSize] = useState(10)

  const queryParams = useMemo(() => ({
    branch: branch || undefined,
    keyword: keyword.trim() || undefined,
    page,
    page_size: pageSize,
  }), [branch, keyword, page, pageSize])

  const archivesQuery = useWorkflowBranchArchives(queryParams, open)
  const deleteMutation = useDeleteWorkflowBranchArchive()

  const records = archivesQuery.data?.items || []
  const total = archivesQuery.data?.total ?? 0
  const branchOptions = useMemo(
    () => (archivesQuery.data?.branches || []).map((b) => ({ label: b, value: b })),
    [archivesQuery.data?.branches],
  )

  const handleDelete = async (record: WorkflowBranchArchiveRecord) => {
    try {
      await deleteMutation.mutateAsync(record.id)
      message.success('已删除该历史归档')
    } catch (error) {
      const detail = (error as { response?: { data?: { detail?: string } } }).response?.data?.detail
      message.error(detail || '删除归档失败')
    }
  }

  return (
    <Drawer
      title="分支聚合历史归档"
      width={860}
      open={open}
      onClose={onClose}
      destroyOnClose={false}
      styles={{ body: { padding: '16px 20px', background: 'var(--surface-canvas)' } }}
    >
      <div className="ci-archive-toolbar">
        <Space size={8} wrap>
          <Select
            size="small"
            allowClear
            showSearch
            placeholder="全部分支"
            style={{ width: 210 }}
            value={branch}
            options={branchOptions}
            onChange={(val) => {
              setPage(1)
              setBranch(val)
            }}
          />
          <Input
            size="small"
            allowClear
            prefix={<SearchOutlined style={{ color: 'var(--text-tertiary)' }} />}
            placeholder="搜索备注 / Workflow / Run #（回车搜索）"
            style={{ width: 280 }}
            value={searchInput}
            onChange={(e) => {
              const next = e.target.value
              setSearchInput(next)
              if (!next) {
                setPage(1)
                setKeyword('')
              }
            }}
            onPressEnter={() => {
              setPage(1)
              setKeyword(searchInput)
            }}
          />
        </Space>
        <Button
          size="small"
          icon={<ReloadOutlined />}
          loading={archivesQuery.isRefetching} disabled={archivesQuery.isLoading}
          onClick={() => void archivesQuery.refetch()}
        >
          刷新
        </Button>
      </div>

      <Spin spinning={archivesQuery.isLoading}>
        {records.length === 0 ? (
          <Card variant="borderless" style={{ borderRadius: 10 }}>
            <Empty
              description={
                branch || keyword
                  ? '当前筛选条件下暂无历史归档记录'
                  : '暂无历史归档，可在分支卡片右上角点击「归档」保存当前快照'
              }
              style={{ padding: '24px 0' }}
            />
          </Card>
        ) : (
          <div className="ci-archive-list">
            {records.map((record) => (
              <Card
                key={record.id}
                variant="borderless"
                className={`ci-branch-card ${getArchiveAccentClass(record)}`}
                styles={{ body: { padding: 0 } }}
              >
                <div className="ci-branch-card-header">
                  <div className="ci-archive-card-head-left">
                    <div className="ci-branch-card-title-wrap">
                      <BranchesOutlined className="ci-branch-card-icon" />
                      <Text strong className="ci-branch-card-branch" ellipsis={{ tooltip: record.branch }}>
                        {record.branch}
                      </Text>
                      {record.is_custom_branch && (
                        <Tag color="cyan" style={{ marginInlineEnd: 0, fontSize: 11, lineHeight: '18px' }}>
                          自定义分支
                        </Tag>
                      )}
                      {record.title && (
                        <Text type="secondary" style={{ fontSize: 12 }}>
                          {record.title}
                        </Text>
                      )}
                    </div>
                    <Space size={12} wrap className="ci-archive-meta-line">
                      <span>
                        <ClockCircleOutlined style={{ marginRight: 4 }} />
                        归档于 {formatTimezone(record.archived_at, 'YYYY-MM-DD HH:mm:ss')}
                      </span>
                      {record.archived_by && (
                        <span>
                          <UserOutlined style={{ marginRight: 4 }} />
                          {record.archived_by}
                        </span>
                      )}
                      {record.note && (
                        <span className="ci-archive-note">备注：{record.note}</span>
                      )}
                    </Space>
                  </div>
                  <Space size={6} wrap className="ci-branch-card-stats">
                    <Tag style={{ marginInlineEnd: 0 }}>{record.total_workflows} 个</Tag>
                    {record.success_workflows > 0 && (
                      <Tag color="success" style={{ marginInlineEnd: 0 }}>✓ {record.success_workflows}</Tag>
                    )}
                    {record.failure_workflows > 0 && (
                      <Tag color="error" style={{ marginInlineEnd: 0 }}>✗ {record.failure_workflows}</Tag>
                    )}
                    {record.running_workflows > 0 && (
                      <Tag color="processing" style={{ marginInlineEnd: 0 }}>↻ {record.running_workflows}</Tag>
                    )}
                    <Popconfirm
                      placement="topRight"
                      title="确定删除这条历史归档？"
                      okText="删除"
                      cancelText="取消"
                      okButtonProps={{ danger: true }}
                      onConfirm={() => void handleDelete(record)}
                    >
                      <Button
                        size="small"
                        type="text"
                        danger
                        icon={<DeleteOutlined />}
                        loading={deleteMutation.isPending}
                      />
                    </Popconfirm>
                  </Space>
                </div>

                <div className="ci-branch-card-body">
                  {record.items.map((item) => {
                    const tone = getItemHealthTone(item)
                    return (
                      <div key={`${record.id}-${item.workflow_key}-${item.run_id}`} className="ci-branch-wf-item">
                        <div className="ci-branch-wf-main ci-branch-wf-main--readonly">
                          <div className="ci-branch-wf-left">
                            <span className={`ci-branch-wf-dot ci-branch-wf-dot--${tone}`} />
                            <Tooltip title={item.workflow_name}>
                              <Text strong className="ci-branch-wf-name">{item.display_name || item.workflow_name}</Text>
                            </Tooltip>
                            {item.is_replaced && (
                              <Tag color="gold" style={{ marginInlineEnd: 0, fontSize: 11, lineHeight: '17px', paddingInline: 4 }}>
                                已替换
                              </Tag>
                            )}
                          </div>
                          <div className="ci-branch-wf-meta">
                            <span className="ci-branch-wf-run-id">
                              {item.html_url ? (
                                <a href={item.html_url} target="_blank" rel="noopener noreferrer">
                                  #{item.run_id}
                                </a>
                              ) : (
                                `#${item.run_id}`
                              )}
                            </span>
                            <span className="ci-branch-wf-state">{renderItemStateTag(item)}</span>
                            {item.cases && (
                              <span className="ci-branch-wf-cases">{renderItemCases(item)}</span>
                            )}
                            <Tooltip title={item.created_at ? formatTimezone(item.created_at, 'YYYY-MM-DD HH:mm:ss') : '--'}>
                              <Text type="secondary" className="ci-branch-wf-time">
                                {item.created_at ? formatTimezone(item.created_at, 'MM-DD HH:mm') : '--'}
                              </Text>
                            </Tooltip>
                          </div>
                        </div>
                      </div>
                    )
                  })}
                </div>
              </Card>
            ))}
          </div>
        )}

        {total > pageSize && (
          <div style={{ marginTop: 14, display: 'flex', justifyContent: 'flex-end' }}>
            <Pagination
              size="small"
              current={page}
              pageSize={pageSize}
              total={total}
              showSizeChanger
              pageSizeOptions={['10', '20', '50']}
              showTotal={(t) => `共 ${t} 条归档`}
              onChange={(nextPage, nextSize) => {
                setPage(nextSize === pageSize ? nextPage : 1)
                setPageSize(nextSize)
              }}
            />
          </div>
        )}
      </Spin>
    </Drawer>
  )
}
