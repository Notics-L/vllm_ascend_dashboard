import { useCallback, useMemo, useState } from 'react'
import { Link } from 'react-router-dom'
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query'
import {
  Alert,
  App,
  Button,
  Empty,
  Form,
  Input,
  Modal,
  Popconfirm,
  Select,
  Space,
  Switch,
  Table,
  Tag,
  Typography,
} from 'antd'
import type { ColumnsType } from 'antd/es/table'
import {
  ArrowRightOutlined,
  CheckCircleFilled,
  PlusOutlined,
  ReloadOutlined,
  SafetyCertificateOutlined,
} from '@ant-design/icons'
import {
  createAdminPermission,
  getAdminPermissions,
  getWorkflowActionError,
  updateUserPermissions,
  type WorkflowActionPermission,
} from '../services/workflowActions'
import { getUsers, type User } from '../services/users'
import { useCurrentUser } from '../hooks/useCurrentUser'
import { LoadingState, RefreshProgress } from './LoadingFeedback'
import { formatTimezone } from '../utils/timezone'
import WorkflowActionCredential from './WorkflowActionCredential'
import WorkflowActionGitHubPolicy from './WorkflowActionGitHubPolicy'

const { Title, Text } = Typography

interface PermissionFormValues {
  usernames?: string[]
  actionsPermission: boolean
}

type AccessLevel = 'full' | 'partial' | 'conditional' | 'none'

interface CapabilityCell {
  level: AccessLevel
  text: string
}

interface RoleCapabilityRow {
  key: string
  domain: string
  user: CapabilityCell
  admin: CapabilityCell
  super_admin: CapabilityCell
}

const ROLE_LABELS: Record<string, string> = {
  user: '社区成员',
  admin: '管理员',
  super_admin: '超级管理员',
}

const ROLE_TAG_COLORS: Record<string, string> = {
  user: 'default',
  admin: 'blue',
  super_admin: 'purple',
}

const CAPABILITY_ROWS: RoleCapabilityRow[] = [
  {
    key: 'dashboards',
    domain: '常规看板与诊断',
    user: { level: 'partial', text: '查看' },
    admin: { level: 'full', text: '查看与操作' },
    super_admin: { level: 'full', text: '全部权限' },
  },
  {
    key: 'boards-notify',
    domain: '看板配置与通知',
    user: { level: 'none', text: '—' },
    admin: { level: 'full', text: '配置与推送' },
    super_admin: { level: 'full', text: '全部权限' },
  },
  {
    key: 'stats',
    domain: '使用统计',
    user: { level: 'none', text: '—' },
    admin: { level: 'partial', text: '查看统计' },
    super_admin: { level: 'full', text: '查看与穿透成员' },
  },
  {
    key: 'actions',
    domain: 'Actions 操作授权',
    user: { level: 'conditional', text: '需单独授权' },
    admin: { level: 'full', text: '授权与策略管理' },
    super_admin: { level: 'full', text: '全部权限' },
  },
  {
    key: 'directory',
    domain: '成员目录管理',
    user: { level: 'none', text: '—' },
    admin: { level: 'none', text: '—' },
    super_admin: { level: 'full', text: '增删改与批量导入' },
  },
  {
    key: 'system-config',
    domain: '系统全局配置',
    user: { level: 'none', text: '—' },
    admin: { level: 'none', text: '—' },
    super_admin: { level: 'full', text: '全部权限' },
  },
]

function normalizeUsernames(items: string[] = []): string[] {
  const seen = new Set<string>()
  const result: string[] = []
  for (const raw of items) {
    for (const part of raw.split(/[\r\n,，]+/)) {
      const cleaned = part.trim()
      if (!cleaned) continue
      const key = cleaned.toLowerCase()
      if (!seen.has(key)) {
        seen.add(key)
        result.push(cleaned)
      }
    }
  }
  return result
}

function renderCapabilityCell(cell: CapabilityCell) {
  if (cell.level === 'none') {
    return <Text type="secondary">—</Text>
  }
  if (cell.level === 'conditional') {
    return (
      <Tag color="warning" bordered={false} style={{ marginInlineEnd: 0 }}>
        {cell.text}
      </Tag>
    )
  }
  return (
    <Space size={6}>
      <CheckCircleFilled
        aria-hidden="true"
        style={{
          color: cell.level === 'full' ? 'var(--status-success)' : 'var(--brand-600)',
          fontSize: 13,
        }}
      />
      <Text style={{ color: 'var(--text-primary)' }}>{cell.text}</Text>
    </Space>
  )
}

function WorkflowActionPermissions() {
  const { message } = App.useApp()
  const queryClient = useQueryClient()
  const [form] = Form.useForm<PermissionFormValues>()
  const [editing, setEditing] = useState<WorkflowActionPermission | 'batch' | null>(null)
  const [search, setSearch] = useState('')
  const [togglingUser, setTogglingUser] = useState<string | null>(null)

  const { data: currentUser } = useCurrentUser()
  const isSuperAdmin = currentUser?.role === 'super_admin'

  const usersQuery = useQuery({
    queryKey: ['users'],
    queryFn: getUsers,
    enabled: isSuperAdmin,
    staleTime: 60_000,
  })

  const permissions = useQuery({
    queryKey: ['workflow-action-admin-permissions'],
    queryFn: getAdminPermissions,
  })

  const invalidatePermissions = () => {
    for (const key of [
      'workflow-action-admin-permissions',
      'workflow-actions-permission',
    ]) {
      void queryClient.invalidateQueries({ queryKey: [key] })
    }
  }

  const save = useMutation({
    mutationFn: async ({ usernames, actionsPermission }: PermissionFormValues) => {
      if (editing === 'batch') {
        const cleaned = normalizeUsernames(usernames)
        const result = await createAdminPermission({
          usernames: cleaned,
          actions_permission: actionsPermission,
        })
        return `${result.created_count} 人已获得 Actions 模块操作权限`
      }
      if (editing) {
        await updateUserPermissions(editing.username, actionsPermission)
      }
      return '用户授权已更新'
    },
    onSuccess: (notice) => {
      message.success(notice)
      setEditing(null)
      invalidatePermissions()
    },
  })

  const quickToggle = useMutation({
    mutationFn: async ({
      username,
      allowed,
    }: {
      username: string
      allowed: boolean
    }) => {
      setTogglingUser(username)
      await updateUserPermissions(username, allowed)
      return { username, allowed }
    },
    onSuccess: ({ username, allowed }) => {
      message.success(
        allowed
          ? `已开启 ${username} 的 Actions 操作权限`
          : `已收回 ${username} 的 Actions 操作权限`,
      )
      invalidatePermissions()
    },
    onError: (error) => {
      message.error(getWorkflowActionError(error))
    },
    onSettled: () => {
      setTogglingUser(null)
    },
  })

  const userByName = useMemo(() => {
    const map = new Map<string, User>()
    for (const u of usersQuery.data ?? []) {
      map.set(u.username.toLowerCase(), u)
    }
    return map
  }, [usersQuery.data])

  const roleCounts = useMemo(() => {
    const counts = { user: 0, admin: 0, super_admin: 0 }
    for (const u of usersQuery.data ?? []) {
      if (u.role === 'super_admin') counts.super_admin += 1
      else if (u.role === 'admin') counts.admin += 1
      else counts.user += 1
    }
    return counts
  }, [usersQuery.data])

  const authorizedSet = useMemo(
    () =>
      new Set(
        (permissions.data ?? [])
          .filter((item) => item.actions_permission)
          .map((item) => item.username.toLowerCase()),
      ),
    [permissions.data],
  )

  const pickerOptions = useMemo(() => {
    if (!isSuperAdmin || !usersQuery.data) return []
    return usersQuery.data
      .filter((u) => !authorizedSet.has(u.username.toLowerCase()))
      .map((u) => ({
        value: u.username,
        label: u.username,
        email: u.email,
        role: u.role,
        isActive: u.is_active,
        searchText: `${u.username} ${u.email ?? ''} ${ROLE_LABELS[u.role] ?? u.role}`.toLowerCase(),
      }))
  }, [isSuperAdmin, usersQuery.data, authorizedSet])

  const filteredPermissions = useMemo(() => {
    const rows = permissions.data ?? []
    const keyword = search.trim().toLowerCase()
    if (!keyword) return rows
    return rows.filter(
      (item) =>
        item.username.toLowerCase().includes(keyword) ||
        item.granted_by.toLowerCase().includes(keyword),
    )
  }, [permissions.data, search])

  const openModal = useCallback(
    (record: WorkflowActionPermission | 'batch') => {
      save.reset()
      setEditing(record)
    },
    [save],
  )

  const matrixColumns: ColumnsType<RoleCapabilityRow> = useMemo(() => {
    const renderRoleHeader = (roleKey: 'user' | 'admin' | 'super_admin') => (
      <div style={{ display: 'flex', alignItems: 'center', gap: 8, flexWrap: 'wrap' }}>
        <span>{ROLE_LABELS[roleKey]}</span>
        {isSuperAdmin && usersQuery.data && (
          <Link
            to={`/admin/users?role=${roleKey}`}
            className="stripe-action-link"
            style={{ fontSize: 12, fontVariantNumeric: 'tabular-nums' }}
          >
            {roleCounts[roleKey]} 人
            <ArrowRightOutlined style={{ fontSize: 10 }} />
          </Link>
        )}
      </div>
    )

    return [
      {
        title: '平台能力域',
        dataIndex: 'domain',
        width: 180,
        render: (text: string) => (
          <Text strong style={{ color: 'var(--text-primary)' }}>
            {text}
          </Text>
        ),
      },
      {
        title: renderRoleHeader('user'),
        dataIndex: 'user',
        width: 160,
        render: renderCapabilityCell,
      },
      {
        title: renderRoleHeader('admin'),
        dataIndex: 'admin',
        width: 170,
        render: renderCapabilityCell,
      },
      {
        title: renderRoleHeader('super_admin'),
        dataIndex: 'super_admin',
        width: 190,
        render: renderCapabilityCell,
      },
    ]
  }, [isSuperAdmin, usersQuery.data, roleCounts])

  const triggerQuickToggle = quickToggle.mutate

  const permissionColumns: ColumnsType<WorkflowActionPermission> = useMemo(
    () => [
      {
        title: '成员',
        dataIndex: 'username',
        width: 220,
        render: (username: string) => {
          const matched = userByName.get(username.toLowerCase())
          return (
            <div style={{ display: 'flex', flexDirection: 'column', gap: 2 }}>
              <Space size={6} wrap>
                {isSuperAdmin ? (
                  <Link
                    to={`/admin/users?q=${encodeURIComponent(username)}`}
                    className="stripe-action-link"
                  >
                    {username}
                  </Link>
                ) : (
                  <Text strong style={{ color: 'var(--text-primary)' }}>
                    {username}
                  </Text>
                )}
                {matched && (
                  <Tag
                    color={ROLE_TAG_COLORS[matched.role] ?? 'default'}
                    bordered={false}
                    style={{ marginInlineEnd: 0 }}
                  >
                    {ROLE_LABELS[matched.role] ?? matched.role}
                  </Tag>
                )}
              </Space>
              {matched?.email && (
                <Text type="secondary" style={{ fontSize: 12 }}>
                  {matched.email}
                </Text>
              )}
            </div>
          )
        },
      },
      {
        title: 'Actions 操作权限',
        dataIndex: 'actions_permission',
        width: 160,
        render: (allowed: boolean, record) =>
          allowed ? (
            <Popconfirm
              title={`收回 ${record.username} 的 Actions 操作权限？`}
              okText="确认收回"
              okButtonProps={{ danger: true }}
              cancelText="取消"
              onConfirm={() =>
                triggerQuickToggle({ username: record.username, allowed: false })
              }
            >
              <Switch
                size="small"
                checked={allowed}
                loading={togglingUser === record.username}
                checkedChildren="已授权"
                unCheckedChildren="未授权"
                aria-label={`切换 ${record.username} 的 Actions 操作权限`}
              />
            </Popconfirm>
          ) : (
            <Switch
              size="small"
              checked={allowed}
              loading={togglingUser === record.username}
              checkedChildren="已授权"
              unCheckedChildren="未授权"
              onChange={(checked) =>
                triggerQuickToggle({ username: record.username, allowed: checked })
              }
              aria-label={`切换 ${record.username} 的 Actions 操作权限`}
            />
          ),
      },
      {
        title: '授权人',
        dataIndex: 'granted_by',
        width: 140,
        render: (value: string) => value || <Text type="secondary">—</Text>,
      },
      {
        title: '授权时间',
        dataIndex: 'created_at',
        width: 180,
        render: (value: string) => (
          <span style={{ fontVariantNumeric: 'tabular-nums' }}>{formatTimezone(value)}</span>
        ),
      },
      {
        title: '操作',
        width: 90,
        align: 'right',
        render: (_, record) => (
          <Button
            type="link"
            size="small"
            onClick={() => openModal(record)}
            aria-label={`编辑 ${record.username} 的 Actions 授权`}
          >
            编辑
          </Button>
        ),
      },
    ],
    [isSuperAdmin, userByName, togglingUser, triggerQuickToggle, openModal],
  )

  const useDirectoryPicker = isSuperAdmin && !usersQuery.isError

  return (
    <div className="stripe-page-container ws-container-scope ws-stack">
      <div className="stripe-page-header" style={{ marginBottom: 0 }}>
        <Title level={3} className="stripe-page-title">
          <SafetyCertificateOutlined className="stripe-page-icon" />
          权限与授权
        </Title>
      </div>

      {/* Section 1: 角色能力矩阵 */}
      <section className="ws-section-card ws-section-card--flush" aria-label="角色能力矩阵">
        <div className="ws-section-header">
          <div className="ws-section-header__copy">
            <div className="ws-section-title">角色能力矩阵</div>
          </div>
          {isSuperAdmin && (
            <div className="ws-section-actions">
              <Link to="/admin/users" className="stripe-action-link">
                管理成员目录
                <ArrowRightOutlined />
              </Link>
            </div>
          )}
        </div>
        <div className="ws-section-body">
          <div className="ws-table-scroll" tabIndex={0} role="region" aria-label="角色能力对比表">
            <Table<RoleCapabilityRow>
              rowKey="key"
              size="small"
              pagination={false}
              columns={matrixColumns}
              dataSource={CAPABILITY_ROWS}
              scroll={{ x: 680 }}
            />
          </div>
        </div>
      </section>

      {/* Section 2: Actions 模块操作授权 */}
      <section
        className="ws-section-card ws-section-card--flush"
        style={{ position: 'relative' }}
        aria-label="Actions 模块操作授权"
        aria-busy={permissions.isFetching}
      >
        {permissions.isFetching && !!permissions.data && (
          <RefreshProgress label="正在刷新 Actions 授权列表" />
        )}
        <div className="ws-section-header">
          <div className="ws-section-header__copy">
            <div className="ws-section-title">
              Actions 模块操作授权
              {permissions.data && (
                <Tag
                  bordered={false}
                  color="blue"
                  style={{ marginInlineEnd: 0, fontVariantNumeric: 'tabular-nums' }}
                >
                  {permissions.data.length} 人已授权
                </Tag>
              )}
            </div>
          </div>
          <div className="ws-section-actions">
            <Input.Search
              allowClear
              placeholder="搜索用户名或授权人"
              value={search}
              onChange={(e) => setSearch(e.target.value)}
              style={{ width: 210 }}
            />
            <Button
              icon={<ReloadOutlined spin={permissions.isFetching} />}
              onClick={() => void permissions.refetch()}
              aria-label="刷新 Actions 授权列表"
            >
              刷新
            </Button>
            <Button
              type="primary"
              icon={<PlusOutlined />}
              onClick={() => openModal('batch')}
            >
              添加授权
            </Button>
          </div>
        </div>
        <div className="ws-section-body">
          {permissions.isError && (
            <div style={{ padding: 16 }}>
              <Alert
                type="error"
                showIcon
                message="授权列表加载失败"
                description={getWorkflowActionError(permissions.error)}
                action={
                  <Button size="small" onClick={() => void permissions.refetch()}>
                    重试
                  </Button>
                }
              />
            </div>
          )}

          {permissions.isLoading && !permissions.data ? (
            <LoadingState label="正在加载 Actions 授权列表..." />
          ) : (
            <div className="ws-table-scroll" tabIndex={0} role="region" aria-label="Actions 授权成员表">
              <Table<WorkflowActionPermission>
                rowKey="username"
                size="small"
                dataSource={filteredPermissions}
                columns={permissionColumns}
                locale={{
                  emptyText: (
                    <Empty
                      image={Empty.PRESENTED_IMAGE_SIMPLE}
                      description={
                        search.trim() ? '未找到匹配的已授权成员' : '暂无已授权成员'
                      }
                    />
                  ),
                }}
                pagination={
                  filteredPermissions.length > 10
                    ? {
                        pageSize: 10,
                        showSizeChanger: false,
                        showTotal: (total) => `共 ${total} 条`,
                      }
                    : false
                }
                scroll={filteredPermissions.length > 0 ? { x: 640 } : undefined}
              />
            </div>
          )}
        </div>
      </section>

      {/* Section 3: Actions 凭据与 GitHub 策略 */}
      <section
        className="ws-bento-2col ws-bento-align-start"
        aria-label="Actions 凭据与 GitHub 安全策略"
      >
        <WorkflowActionCredential />
        <WorkflowActionGitHubPolicy />
      </section>

      <Modal
        title={
          editing === 'batch'
            ? '添加 Actions 模块授权'
            : `编辑 ${editing?.username ?? ''} 的授权`
        }
        open={editing !== null}
        className="stripe-modal"
        destroyOnHidden
        maskClosable={!save.isPending}
        closable={!save.isPending}
        keyboard={!save.isPending}
        afterClose={() => {
          save.reset()
        }}
        onCancel={() => setEditing(null)}
        onOk={() => form.submit()}
        confirmLoading={save.isPending}
        okText={editing === 'batch' ? '确认授权' : '保存'}
        cancelText="取消"
      >
        {save.isError && (
          <Alert
            type="error"
            showIcon
            style={{ marginBottom: 16 }}
            message={getWorkflowActionError(save.error)}
          />
        )}
        <Form<PermissionFormValues>
          key={editing === 'batch' ? 'batch' : editing?.username ?? 'closed'}
          form={form}
          clearOnDestroy
          layout="vertical"
          initialValues={{
            usernames: [],
            actionsPermission:
              editing === 'batch' ? true : Boolean(editing?.actions_permission),
          }}
          onFinish={(values) => save.mutate(values)}
        >
          {editing === 'batch' && (
            <Form.Item
              name="usernames"
              label="授权成员"
              rules={[
                {
                  validator: async (_, value: string[] | undefined) => {
                    if (normalizeUsernames(value).length === 0) {
                      throw new Error('请至少选择或输入一名成员')
                    }
                  },
                },
              ]}
              extra={
                useDirectoryPicker
                  ? '已自动排除当前已授权成员'
                  : '输入用户名按回车添加，支持粘贴逗号或换行分隔的多个用户名'
              }
            >
              {useDirectoryPicker ? (
                <Select
                  mode="multiple"
                  showSearch
                  allowClear
                  loading={usersQuery.isLoading}
                  placeholder="搜索用户名、邮箱或角色"
                  optionFilterProp="searchText"
                  options={pickerOptions}
                  notFoundContent={
                    pickerOptions.length === 0
                      ? '全部成员均已获得 Actions 权限'
                      : '未找到匹配成员'
                  }
                  optionRender={(option) => {
                    const data = option.data as (typeof pickerOptions)[number]
                    return (
                      <div
                        style={{
                          display: 'flex',
                          alignItems: 'center',
                          justifyContent: 'space-between',
                          gap: 8,
                        }}
                      >
                        <div style={{ minWidth: 0, overflow: 'hidden', textOverflow: 'ellipsis' }}>
                          <Text strong style={{ color: 'var(--text-primary)' }}>
                            {data.value}
                          </Text>
                          <Text type="secondary" style={{ marginInlineStart: 8, fontSize: 12 }}>
                            {data.email || '未绑定邮箱'}
                          </Text>
                        </div>
                        <Space size={4}>
                          {!data.isActive && (
                            <Tag color="default" bordered={false} style={{ marginInlineEnd: 0 }}>
                              已禁用
                            </Tag>
                          )}
                          <Tag
                            color={ROLE_TAG_COLORS[data.role] ?? 'default'}
                            bordered={false}
                            style={{ marginInlineEnd: 0 }}
                          >
                            {ROLE_LABELS[data.role] ?? data.role}
                          </Tag>
                        </Space>
                      </div>
                    )
                  }}
                />
              ) : (
                <Select
                  mode="tags"
                  open={false}
                  tokenSeparators={[',', '，', '\n', ' ']}
                  placeholder="输入用户名后按回车确认"
                />
              )}
            </Form.Item>
          )}
          <Form.Item
            name="actionsPermission"
            label="Actions 模块操作权限"
            valuePropName="checked"
            extra="仅查看函数与操作日志无需此授权；关闭后立即收回操作权限。"
          >
            <Switch disabled={editing === 'batch'} />
          </Form.Item>
        </Form>
      </Modal>
    </div>
  )
}

export default WorkflowActionPermissions
