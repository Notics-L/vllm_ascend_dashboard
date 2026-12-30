import { useCallback, useEffect, useMemo, useRef, useState } from 'react'
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query'
import {
  App,
  Button,
  Drawer,
  Form,
  Input,
  Popconfirm,
  Radio,
  Select,
  Space,
  Table,
  Tag,
  Typography,
} from 'antd'
import type { TableColumnsType, TableProps } from 'antd'
import {
  BulbOutlined,
  CheckCircleOutlined,
  ClockCircleOutlined,
  CompassOutlined,
  DeleteOutlined,
  DesktopOutlined,
  EyeOutlined,
  MessageOutlined,
  MinusCircleOutlined,
  PictureOutlined,
  ReloadOutlined,
  SaveOutlined,
  SyncOutlined,
  UserOutlined,
} from '@ant-design/icons'
import {
  deleteAdminFeedback,
  getAdminFeedbacks,
  updateAdminFeedback,
  type FeedbackCategory,
  type FeedbackItem,
  type FeedbackStatus,
  type FeedbackUpdatePayload,
} from '../services/feedback'
import {
  FEEDBACK_CATEGORIES,
  FEEDBACK_CATEGORY_MAP,
  FEEDBACK_STATUSES,
  FEEDBACK_STATUS_MAP,
} from '../utils/feedbackMeta'
import { usePermissions } from '../hooks/usePermissions'
import { responseErrorText } from '../utils/requestError'
import { formatTimezone } from '../utils/timezone'
import { RefreshProgress } from '../components/LoadingFeedback'
import FeedbackAttachmentGallery from '../components/FeedbackAttachmentGallery'
import '../components/FeedbackModal.css'
import './FeedbackManagement.css'

const { Text, Paragraph } = Typography

const SEARCH_DEBOUNCE_MS = 250
const TABLE_SCROLL = { x: 980 }

type StatusFilterValue = 'all' | FeedbackStatus
type CategoryFilterValue = 'all' | FeedbackCategory

interface ReplyFormValues {
  status: FeedbackStatus
  admin_reply: string
}

const CATEGORY_FILTER_OPTIONS = [
  { label: '全部分类', value: 'all' },
  ...FEEDBACK_CATEGORIES.map((item) => ({ label: item.label, value: item.value })),
]

function StatusTag({ status }: { status: FeedbackStatus }) {
  const meta = FEEDBACK_STATUS_MAP[status] ?? FEEDBACK_STATUS_MAP.pending
  const icon =
    status === 'pending' ? (
      <ClockCircleOutlined aria-hidden />
    ) : status === 'in_progress' ? (
      <SyncOutlined aria-hidden />
    ) : status === 'adopted' ? (
      <BulbOutlined aria-hidden />
    ) : status === 'resolved' ? (
      <CheckCircleOutlined aria-hidden />
    ) : (
      <MinusCircleOutlined aria-hidden />
    )
  return (
    <Tag color={meta.color} icon={icon} className="fbm-tag">
      {meta.label}
    </Tag>
  )
}

interface FeedbackDetailDrawerProps {
  item: FeedbackItem
  canManage: boolean
  saving: boolean
  deleting: boolean
  onClose: () => void
  onSave: (feedbackId: number, payload: FeedbackUpdatePayload) => void
  onDelete: (feedbackId: number) => void
}

function FeedbackDetailDrawer({
  item,
  canManage,
  saving,
  deleting,
  onClose,
  onSave,
  onDelete,
}: FeedbackDetailDrawerProps) {
  const [form] = Form.useForm<ReplyFormValues>()
  const catMeta = FEEDBACK_CATEGORY_MAP[item.category] ?? FEEDBACK_CATEGORY_MAP.other

  useEffect(() => {
    form.setFieldsValue({
      status: item.status,
      admin_reply: item.admin_reply ?? '',
    })
  }, [form, item.admin_reply, item.id, item.status])

  const handleSubmit = useCallback(
    (values: ReplyFormValues) => {
      onSave(item.id, {
        status: values.status,
        admin_reply: values.admin_reply.trim(),
      })
    },
    [item.id, onSave],
  )

  return (
    <Drawer
      open
      width={560}
      onClose={onClose}
      destroyOnHidden
      title={
        <Space size={8} wrap>
          <Tag color={catMeta.color} className="fbm-tag">
            {catMeta.label}
          </Tag>
          <StatusTag status={item.status} />
          <span>反馈详情 #{item.id}</span>
        </Space>
      }
      extra={
        canManage ? (
          <Popconfirm
            title="确认删除该反馈？"
            description="删除后无法恢复，仅建议用于清理重复或无效内容。"
            okText="确认删除"
            cancelText="取消"
            okButtonProps={{ danger: true, loading: deleting }}
            onConfirm={() => onDelete(item.id)}
          >
            <Button danger size="small" icon={<DeleteOutlined />} loading={deleting}>
              删除
            </Button>
          </Popconfirm>
        ) : null
      }
    >
      <div className="fbm-drawer-body">
        <div className="fbm-detail-section">
          <div className="fbm-meta-grid">
            <div className="fbm-meta-item">
              <UserOutlined aria-hidden />
              <span className="fbm-meta-label">提交人</span>
              <span className="fbm-meta-val">{item.username}</span>
            </div>
            <div className="fbm-meta-item">
              <ClockCircleOutlined aria-hidden />
              <span className="fbm-meta-label">提交时间</span>
              <span className="fbm-meta-val">
                {item.created_at ? formatTimezone(item.created_at, 'YYYY-MM-DD HH:mm:ss') : '-'}
              </span>
            </div>
            {item.page_path && (
              <div className="fbm-meta-item fbm-meta-item--full">
                <CompassOutlined aria-hidden />
                <span className="fbm-meta-label">来源页面</span>
                <span className="fbm-meta-val">
                  {item.page_title ? `${item.page_title} · ` : ''}
                  <code>{item.page_path}</code>
                </span>
              </div>
            )}
            {item.client_info && (
              <div className="fbm-meta-item fbm-meta-item--full">
                <DesktopOutlined aria-hidden />
                <span className="fbm-meta-label">运行环境</span>
                <span className="fbm-meta-val">{item.client_info}</span>
              </div>
            )}
          </div>

          <div className="fbm-content-card">
            <div className="fbm-content-label">问题描述</div>
            <Paragraph className="fbm-content-text">{item.content}</Paragraph>
            {(item.attachments ?? []).length > 0 && (
              <div className="fbm-drawer-attachments">
                <div className="fbm-content-label">附图（{(item.attachments ?? []).length} 张，点击放大）</div>
                <FeedbackAttachmentGallery attachments={item.attachments ?? []} thumbSize={88} />
              </div>
            )}
          </div>
        </div>

        <div className="fbm-reply-section">
          <div className="fbm-section-heading">
            <span>处理与回复</span>
            {item.replied_by_username && item.replied_at && (
              <Text type="secondary" className="fbm-replied-note">
                最近回复：{item.replied_by_username} · {formatTimezone(item.replied_at, 'YYYY-MM-DD HH:mm')}
              </Text>
            )}
          </div>

          {canManage ? (
            <Form<ReplyFormValues>
              form={form}
              layout="vertical"
              clearOnDestroy
              initialValues={{ status: item.status, admin_reply: item.admin_reply ?? '' }}
              onFinish={handleSubmit}
            >
              <Form.Item name="status" label="处理状态" rules={[{ required: true, message: '请选择状态' }]}>
                <Radio.Group optionType="button" buttonStyle="solid" className="fbm-status-radio">
                  {FEEDBACK_STATUSES.map((st) => (
                    <Radio.Button key={st.value} value={st.value}>
                      {st.label}
                    </Radio.Button>
                  ))}
                </Radio.Group>
              </Form.Item>

              <Form.Item
                name="admin_reply"
                label="管理员回复（用户可在「我的反馈」中看到）"
                rules={[{ max: 4000, message: '回复内容不超过 4000 个字' }]}
              >
                <Input.TextArea
                  rows={5}
                  maxLength={4000}
                  showCount
                  placeholder="填写处理进展、修复计划或说明，留空可清空回复…"
                  className="fbm-reply-textarea"
                />
              </Form.Item>

              <div className="fbm-drawer-actions">
                <Button onClick={onClose}>关闭</Button>
                <Button type="primary" htmlType="submit" icon={<SaveOutlined />} loading={saving}>
                  保存处理结果
                </Button>
              </div>
            </Form>
          ) : (
            <div className="fbm-readonly-reply">
              {item.admin_reply ? (
                <Paragraph className="fbm-content-text">{item.admin_reply}</Paragraph>
              ) : (
                <Text type="secondary">暂未回复（当前账号仅具备只读权限）</Text>
              )}
            </div>
          )}
        </div>
      </div>
    </Drawer>
  )
}

function FeedbackManagement() {
  const { message } = App.useApp()
  const can = usePermissions()
  const canManage = can('feedback.manage')
  const queryClient = useQueryClient()

  const [statusFilter, setStatusFilter] = useState<StatusFilterValue>('all')
  const [categoryFilter, setCategoryFilter] = useState<CategoryFilterValue>('all')
  const [searchInput, setSearchInput] = useState('')
  const [debouncedSearch, setDebouncedSearch] = useState('')
  const [page, setPage] = useState(1)
  const [pageSize, setPageSize] = useState(20)
  const [selectedItem, setSelectedItem] = useState<FeedbackItem | null>(null)
  const timerRef = useRef<number | null>(null)

  useEffect(() => {
    if (timerRef.current !== null) window.clearTimeout(timerRef.current)
    timerRef.current = window.setTimeout(() => {
      setDebouncedSearch(searchInput.trim())
      setPage(1)
    }, SEARCH_DEBOUNCE_MS)
    return () => {
      if (timerRef.current !== null) window.clearTimeout(timerRef.current)
    }
  }, [searchInput])

  const queryParams = useMemo(
    () => ({
      status: statusFilter === 'all' ? undefined : statusFilter,
      category: categoryFilter === 'all' ? undefined : categoryFilter,
      search: debouncedSearch || undefined,
      page,
      page_size: pageSize,
    }),
    [categoryFilter, debouncedSearch, page, pageSize, statusFilter],
  )

  const feedbackQuery = useQuery({
    queryKey: ['admin-feedbacks', queryParams],
    queryFn: () => getAdminFeedbacks(queryParams),
    placeholderData: (prev) => prev,
    staleTime: 15_000,
  })

  const updateMutation = useMutation({
    mutationFn: ({ id, payload }: { id: number; payload: FeedbackUpdatePayload }) =>
      updateAdminFeedback(id, payload),
    onSuccess: (updated) => {
      message.success('已保存处理结果')
      setSelectedItem(updated)
      void queryClient.invalidateQueries({ queryKey: ['admin-feedbacks'] })
      void queryClient.invalidateQueries({ queryKey: ['my-feedbacks'] })
    },
    onError: (error) => {
      message.error(responseErrorText(error) || '更新失败，请稍后重试')
    },
  })

  const deleteMutation = useMutation({
    mutationFn: (id: number) => deleteAdminFeedback(id),
    onSuccess: (_, deletedId) => {
      message.success('反馈已删除')
      setSelectedItem((curr) => (curr?.id === deletedId ? null : curr))
      void queryClient.invalidateQueries({ queryKey: ['admin-feedbacks'] })
      void queryClient.invalidateQueries({ queryKey: ['my-feedbacks'] })
    },
    onError: (error) => {
      message.error(responseErrorText(error) || '删除失败，请稍后重试')
    },
  })

  const handleSaveDetail = useCallback(
    (feedbackId: number, payload: FeedbackUpdatePayload) => {
      updateMutation.mutate({ id: feedbackId, payload })
    },
    [updateMutation],
  )

  const handleDelete = useCallback(
    (feedbackId: number) => {
      deleteMutation.mutate(feedbackId)
    },
    [deleteMutation],
  )

  const counts = feedbackQuery.data?.status_counts
  const statusPills = useMemo(
    () => [
      { value: 'all' as const, label: '全部', count: counts?.total ?? 0 },
      { value: 'pending' as const, label: '待处理', count: counts?.pending ?? 0 },
      { value: 'in_progress' as const, label: '处理中', count: counts?.in_progress ?? 0 },
      { value: 'adopted' as const, label: '已采纳', count: counts?.adopted ?? 0 },
      { value: 'resolved' as const, label: '已解决', count: counts?.resolved ?? 0 },
      { value: 'closed' as const, label: '已关闭', count: counts?.closed ?? 0 },
    ],
    [counts],
  )

  const columns = useMemo<TableColumnsType<FeedbackItem>>(
    () => [
      {
        title: '分类',
        dataIndex: 'category',
        key: 'category',
        width: 104,
        render: (cat: FeedbackCategory) => {
          const meta = FEEDBACK_CATEGORY_MAP[cat] ?? FEEDBACK_CATEGORY_MAP.other
          return (
            <Tag color={meta.color} className="fbm-tag">
              {meta.label}
            </Tag>
          )
        },
      },
      {
        title: '问题描述',
        dataIndex: 'content',
        key: 'content',
        ellipsis: true,
        render: (_: string, record: FeedbackItem) => (
          <div className="fbm-title-cell">
            <button
              type="button"
              className="fbm-content-link"
              onClick={() => setSelectedItem(record)}
            >
              {record.content}
            </button>
            <div className="fbm-row-meta">
              {(record.attachments ?? []).length > 0 && (
                <span className="fbm-img-badge">
                  <PictureOutlined aria-hidden />
                  <span>{(record.attachments ?? []).length} 张附图</span>
                </span>
              )}
              {record.page_path && (
                <span className="fbm-page-path">
                  <CompassOutlined aria-hidden />
                  <span>{record.page_title ? `${record.page_title} · ` : ''}</span>
                  <code>{record.page_path}</code>
                </span>
              )}
            </div>
          </div>
        ),
      },
      {
        title: '提交人',
        dataIndex: 'username',
        key: 'username',
        width: 128,
        ellipsis: true,
      },
      {
        title: '状态',
        dataIndex: 'status',
        key: 'status',
        width: 112,
        render: (status: FeedbackStatus) => <StatusTag status={status} />,
      },
      {
        title: '回复',
        dataIndex: 'admin_reply',
        key: 'admin_reply',
        width: 180,
        ellipsis: true,
        render: (reply: string | null, record: FeedbackItem) =>
          reply ? (
            <div className="fbm-reply-preview">
              <div className="fbm-reply-preview-text">{reply}</div>
              {record.replied_by_username && (
                <Text type="secondary" className="fbm-reply-preview-meta">
                  {record.replied_by_username}
                </Text>
              )}
            </div>
          ) : (
            <Text type="secondary">未回复</Text>
          ),
      },
      {
        title: '提交时间',
        dataIndex: 'created_at',
        key: 'created_at',
        width: 152,
        render: (val: string | null) => (
          <span className="fbm-time-cell">{val ? formatTimezone(val, 'YYYY-MM-DD HH:mm') : '-'}</span>
        ),
      },
      {
        title: '操作',
        key: 'actions',
        width: 120,
        fixed: 'right',
        render: (_: unknown, record: FeedbackItem) => (
          <Space size={4}>
            <Button
              type="link"
              size="small"
              icon={canManage ? <MessageOutlined /> : <EyeOutlined />}
              onClick={() => setSelectedItem(record)}
            >
              {canManage ? '处理' : '查看'}
            </Button>
            {canManage && (
              <Popconfirm
                title="确认删除该反馈？"
                okText="删除"
                cancelText="取消"
                okButtonProps={{ danger: true }}
                onConfirm={() => handleDelete(record.id)}
              >
                <Button type="link" size="small" danger icon={<DeleteOutlined />} aria-label={`删除反馈 #${record.id}`} />
              </Popconfirm>
            )}
          </Space>
        ),
      },
    ],
    [canManage, handleDelete],
  )

  const pagination = useMemo<TableProps<FeedbackItem>['pagination']>(
    () => ({
      current: page,
      pageSize,
      total: feedbackQuery.data?.total ?? 0,
      showSizeChanger: true,
      pageSizeOptions: ['10', '20', '50'],
      showTotal: (total) => `共 ${total} 条反馈`,
      onChange: (nextPage, nextSize) => {
        setPage(nextPage)
        setPageSize(nextSize)
      },
    }),
    [feedbackQuery.data?.total, page, pageSize],
  )

  return (
    <div className="ws-page fbm-page ws-viewport-page">
      <section className="ws-section-card fbm-card">
        {feedbackQuery.isFetching && !feedbackQuery.isLoading && (
          <RefreshProgress label="正在刷新反馈列表…" />
        )}

        <search className="fbm-toolbar" aria-label="筛选意见反馈">
          <div className="fbm-status-pills" role="group" aria-label="按状态筛选">
            {statusPills.map((pill) => {
              const active = statusFilter === pill.value
              return (
                <button
                  key={pill.value}
                  type="button"
                  className={`fbm-pill${active ? ' fbm-pill--active' : ''}`}
                  aria-pressed={active}
                  onClick={() => {
                    setStatusFilter(pill.value)
                    setPage(1)
                  }}
                >
                  <span>{pill.label}</span>
                  <span className="fbm-pill-count">{pill.count}</span>
                </button>
              )
            })}
          </div>

          <div className="fbm-filter-controls">
            <Select
              value={categoryFilter}
              onChange={(val) => {
                setCategoryFilter(val)
                setPage(1)
              }}
              options={CATEGORY_FILTER_OPTIONS}
              className="fbm-category-select"
              aria-label="按分类筛选"
            />
            <Input.Search
              allowClear
              value={searchInput}
              onChange={(e) => setSearchInput(e.target.value)}
              onSearch={(val) => {
                setSearchInput(val)
                setDebouncedSearch(val.trim())
                setPage(1)
              }}
              placeholder="搜索问题描述、提交人或页面路径"
              className="fbm-search-input"
              aria-label="搜索意见反馈"
            />
            <Button
              icon={<ReloadOutlined />}
              onClick={() => void feedbackQuery.refetch()}
              loading={feedbackQuery.isFetching && !feedbackQuery.isLoading}
            >
              刷新
            </Button>
          </div>
        </search>

        <Table<FeedbackItem>
          rowKey="id"
          columns={columns}
          dataSource={feedbackQuery.data?.items ?? []}
          loading={feedbackQuery.isLoading}
          pagination={pagination}
          scroll={TABLE_SCROLL}
          size="middle"
          locale={{ emptyText: '暂无符合条件的反馈记录' }}
        />
      </section>

      {selectedItem && (
        <FeedbackDetailDrawer
          item={selectedItem}
          canManage={canManage}
          saving={updateMutation.isPending}
          deleting={deleteMutation.isPending}
          onClose={() => setSelectedItem(null)}
          onSave={handleSaveDetail}
          onDelete={handleDelete}
        />
      )}
    </div>
  )
}

export default FeedbackManagement
