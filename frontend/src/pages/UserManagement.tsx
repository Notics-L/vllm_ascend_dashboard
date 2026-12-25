import { responseErrorText } from '../utils/requestError'
import { useMemo, useState } from 'react'
import {
  Table,
  Button,
  Tag,
  Space,
  Statistic,
  Modal,
  Form,
  Input,
  Select,
  Switch,
  message,
  Popconfirm,
} from 'antd'
import {
  PlusOutlined,
  EditOutlined,
  DeleteOutlined,
  UserOutlined,
  LockOutlined,
  UploadOutlined,
} from '@ant-design/icons'
import type { FormProps } from 'antd'
import { useUsers, useCreateUser, useUpdateUser, useDeleteUser } from '../hooks/useUsers'
import type { User, UserCreate, UserUpdate } from '../services/users'
import { formatTimezone } from '../utils/timezone'
import ResetPasswordModal from '../components/ResetPasswordModal'
import ImportUsersModal from '../components/ImportUsersModal'
import { useCurrentUser } from '../hooks/useCurrentUser'

type FieldType = {
  username?: string
  email?: string
  password?: string
  role?: string
  is_active?: boolean
}

function UserManagement() {
  const [isModalOpen, setIsModalOpen] = useState(false)
  const [isImportModalOpen, setIsImportModalOpen] = useState(false)
  const [searchText, setSearchText] = useState('')
  const [roleFilter, setRoleFilter] = useState<string>('all')
  const [statusFilter, setStatusFilter] = useState<string>('all')
  const [resetPasswordModalOpen, setResetPasswordModalOpen] = useState(false)
  const [resetPasswordUserId, setResetPasswordUserId] = useState<number | null>(null)
  const [resetPasswordUsername, setResetPasswordUsername] = useState<string>('')
  const [editingUser, setEditingUser] = useState<User | null>(null)
  const [form] = Form.useForm()

  const { data: users, isLoading } = useUsers()
  const { data: currentUser } = useCurrentUser()
  const createMutation = useCreateUser()
  const updateMutation = useUpdateUser()
  const deleteMutation = useDeleteUser()

  const isSuperAdmin = currentUser?.role === 'super_admin'

  const userStats = useMemo(() => {
    const list = users || []
    const active = list.filter((u) => u.is_active).length
    const admins = list.filter((u) => u.role === 'admin' || u.role === 'super_admin').length
    return {
      total: list.length,
      active,
      admins,
      disabled: list.length - active,
    }
  }, [users])

  const hasActiveFilters = Boolean(searchText.trim()) || roleFilter !== 'all' || statusFilter !== 'all'

  const filteredUsers = useMemo(() => {
    const keyword = searchText.trim().toLowerCase()
    return (users || []).filter((user) => {
      if (keyword && !user.username.toLowerCase().includes(keyword) && !(user.email || '').toLowerCase().includes(keyword)) {
        return false
      }
      if (roleFilter !== 'all' && user.role !== roleFilter) {
        return false
      }
      if (statusFilter === 'active' && !user.is_active) {
        return false
      }
      if (statusFilter === 'disabled' && user.is_active) {
        return false
      }
      return true
    })
  }, [users, searchText, roleFilter, statusFilter])

  // 打开新建用户弹窗
  const handleCreate = () => {
    setEditingUser(null)
    form.resetFields()
    setIsModalOpen(true)
  }

  // 打开编辑用户弹窗
  const handleEdit = (user: User) => {
    setEditingUser(user)
    form.setFieldsValue({
      username: user.username,
      email: user.email,
      role: user.role,
      is_active: user.is_active,
    })
    setIsModalOpen(true)
  }

  // 打开重置密码弹窗
  const handleResetPassword = (user: User) => {
    setResetPasswordUserId(user.id)
    setResetPasswordUsername(user.username)
    setResetPasswordModalOpen(true)
  }

  // 删除用户
  const handleDelete = (userId: number) => {
    deleteMutation.mutate(userId, {
      onSuccess: (_data) => {
        message.success('用户已删除')
      },
      onError: (error) => {
        console.error('Delete error:', error)
        const errorMsg = responseErrorText(error) || error.message || '删除失败'
        message.error(errorMsg)
      },
    })
  }

  // 提交表单
  const onFinish: FormProps<FieldType>['onFinish'] = (values) => {
    if (editingUser) {
      // 更新用户
      const updateData: UserUpdate = {
        username: values.username,
        email: values.email,
        role: values.role,
        is_active: values.is_active,
      }
      updateMutation.mutate(
        { userId: editingUser.id, data: updateData },
        {
          onSuccess: () => {
            message.success('用户已更新')
            setIsModalOpen(false)
            form.resetFields()
          },
          onError: (error) => {
            message.error(responseErrorText(error) || '更新失败')
          },
        }
      )
    } else {
      // 创建用户
      const createData: UserCreate = {
        username: values.username!,
        email: values.email,
        password: values.password!,
        role: values.role,
      }
      createMutation.mutate(createData, {
        onSuccess: () => {
          message.success('用户已创建')
          setIsModalOpen(false)
          form.resetFields()
        },
        onError: (error) => {
          message.error(responseErrorText(error) || '创建失败')
        },
      })
    }
  }

  // 新建用户表单字段
  const CreateUserFields = () => (
    <>
      <Form.Item<FieldType>
        label="用户名"
        name="username"
        rules={[
          { required: true, message: '请输入用户名' },
          { min: 3, message: '用户名至少 3 个字符' },
        ]}
      >
        <Input placeholder="请输入用户名" />
      </Form.Item>

      <Form.Item<FieldType>
        label="密码"
        name="password"
        rules={[
          { required: true, message: '请输入密码' },
          { min: 6, message: '密码至少 6 个字符' },
        ]}
      >
        <Input.Password placeholder="请输入密码" />
      </Form.Item>
    </>
  )

  // 角色标签
  const renderRoleTag = (role: string) => {
    const roleMap: Record<string, { color: string; text: string }> = {
      super_admin: { color: 'red', text: '超级管理员' },
      admin: { color: 'orange', text: '管理员' },
      user: { color: 'blue', text: '普通用户' },
    }
    const config = roleMap[role] || { color: 'default', text: role }
    return <Tag bordered={false} color={config.color}>{config.text}</Tag>
  }

  // 状态标签
  const renderStatusTag = (isActive: boolean) => {
    return isActive ? (
      <Tag bordered={false} color="success">正常</Tag>
    ) : (
      <Tag bordered={false} color="default">禁用</Tag>
    )
  }

  // 表格列定义
  const columns = [
    {
      title: 'ID',
      dataIndex: 'id',
      key: 'id',
      width: 68,
      render: (id: number) => <span style={{ fontVariantNumeric: 'tabular-nums', color: 'var(--text-tertiary)' }}>{id}</span>,
    },
    {
      title: '用户名',
      dataIndex: 'username',
      key: 'username',
      render: (text: string) => (
        <span>
          <UserOutlined style={{ marginRight: 8, color: 'var(--brand-600)' }} />
          {text}
        </span>
      ),
    },
    {
      title: '邮箱',
      dataIndex: 'email',
      key: 'email',
      render: (email: string | null) => email || <span style={{ color: 'var(--text-tertiary)' }}>-</span>,
    },
    {
      title: '角色',
      dataIndex: 'role',
      key: 'role',
      render: renderRoleTag,
    },
    {
      title: '状态',
      dataIndex: 'is_active',
      key: 'is_active',
      render: renderStatusTag,
    },
    {
      title: '创建时间',
      dataIndex: 'created_at',
      key: 'created_at',
      render: (date: string) => <span style={{ fontVariantNumeric: 'tabular-nums' }}>{formatTimezone(date)}</span>,
    },
    {
      title: '操作',
      key: 'action',
      width: 280,
      render: (_: unknown, record: User) => (
        <Space size="small">
          <Button
            type="link"
            size="small"
            icon={<EditOutlined />}
            onClick={() => handleEdit(record)}
            disabled={!isSuperAdmin && record.role === 'super_admin'}
          >
            编辑
            {!isSuperAdmin && record.role === 'super_admin' && ' (无权限)'}
          </Button>
          {/* 超级管理员之间不能互相重置密码 */}
          {record.role !== 'super_admin' && (
            <Button
              type="link"
              size="small"
              icon={<LockOutlined />}
              onClick={() => handleResetPassword(record)}
            >
              重置密码
            </Button>
          )}
          {record.role !== 'super_admin' && (
            <Popconfirm
              title="确定要删除此用户吗？"
              onConfirm={() => handleDelete(record.id)}
              okText="确定"
              cancelText="取消"
              okButtonProps={{ loading: deleteMutation.isPending }}
            >
              <Button
                type="link"
                size="small"
                danger
                icon={<DeleteOutlined />}
                loading={deleteMutation.isPending}
              >
                删除
              </Button>
            </Popconfirm>
          )}
        </Space>
      ),
    },
  ]

  return (
    <div className="stripe-page-container ws-container-scope ws-stack">
      {/* 页面标题 */}
      <div
        className="stripe-page-header"
        style={{
          display: 'flex',
          justifyContent: 'space-between',
          alignItems: 'center',
          flexWrap: 'wrap',
          gap: 16,
          marginBottom: 0,
        }}
      >
        <h1 className="stripe-page-title" style={{ margin: 0, fontSize: 24, fontWeight: 400 }}>用户管理</h1>
        <Space align="center">
          <Button
            icon={<UploadOutlined />}
            onClick={() => setIsImportModalOpen(true)}
            disabled={!isSuperAdmin}
          >
            批量导入
          </Button>
          <Button
            type="primary"
            icon={<PlusOutlined />}
            onClick={handleCreate}
            className="stripe-btn-primary"
          >
            新建用户
          </Button>
        </Space>
      </div>

      {/* 4 列 KPI 概览 */}
      <section className="ws-kpi-band ws-kpi-band--cols-4" aria-label="用户概览统计">
        <Statistic
          title="用户总数"
          value={userStats.total}
          valueStyle={{ fontVariantNumeric: 'tabular-nums' }}
        />
        <Statistic
          title="正常启用"
          value={userStats.active}
          valueStyle={{ color: 'var(--status-success)', fontVariantNumeric: 'tabular-nums' }}
        />
        <Statistic
          title="管理员"
          value={userStats.admins}
          valueStyle={{ color: 'var(--brand-600)', fontVariantNumeric: 'tabular-nums' }}
        />
        <Statistic
          title="已禁用"
          value={userStats.disabled}
          valueStyle={{
            color: userStats.disabled > 0 ? 'var(--status-warning)' : 'var(--text-tertiary)',
            fontVariantNumeric: 'tabular-nums',
          }}
        />
      </section>

      {/* 筛选命令栏 */}
      <div
        className="ws-command-bar ws-command-bar--subtle"
        role="toolbar"
        aria-label="用户筛选工具栏"
      >
        <div className="ws-command-bar__start">
          <Input.Search
            allowClear
            aria-label="搜索用户名或邮箱"
            placeholder="搜索用户名或邮箱"
            value={searchText}
            onChange={(e) => setSearchText(e.target.value)}
            style={{ width: 280, maxWidth: '100%' }}
          />
          <Select
            aria-label="按角色筛选"
            value={roleFilter}
            onChange={setRoleFilter}
            style={{ width: 130 }}
            options={[
              { label: '全部角色', value: 'all' },
              { label: '超级管理员', value: 'super_admin' },
              { label: '管理员', value: 'admin' },
              { label: '普通用户', value: 'user' },
            ]}
          />
          <Select
            aria-label="按状态筛选"
            value={statusFilter}
            onChange={setStatusFilter}
            style={{ width: 110 }}
            options={[
              { label: '全部状态', value: 'all' },
              { label: '正常', value: 'active' },
              { label: '禁用', value: 'disabled' },
            ]}
          />
        </div>
        <div className="ws-command-bar__end">
          {hasActiveFilters && (
            <Button
              onClick={() => {
                setSearchText('')
                setRoleFilter('all')
                setStatusFilter('all')
              }}
            >
              重置筛选
            </Button>
          )}
          <Tag bordered={false} style={{ marginInlineEnd: 0, fontVariantNumeric: 'tabular-nums' }}>
            共 {filteredUsers.length} 位用户
          </Tag>
        </div>
      </div>

      {/* 用户列表 */}
      <section className="ws-section-card ws-section-card--flush">
        <div className="ws-section-header">
          <div className="ws-section-header__copy">
            <div className="ws-section-title">用户列表</div>
          </div>
        </div>
        <div className="ws-section-body">
          <div className="ws-table-scroll" tabIndex={0} role="region" aria-label="用户列表表格">
            <Table
              columns={columns}
              dataSource={filteredUsers}
              loading={isLoading}
              rowKey="id"
              scroll={filteredUsers.length > 0 ? { x: 960 } : undefined}
              pagination={{
                pageSize: 20,
                showSizeChanger: false,
                showTotal: (total) => `共 ${total} 位用户`,
              }}
            />
          </div>
        </div>
      </section>

      {/* 新建/编辑用户弹窗 */}
      <Modal
        title={editingUser ? '编辑用户' : '新建用户'}
        open={isModalOpen}
        onCancel={() => {
          setIsModalOpen(false)
          form.resetFields()
        }}
        footer={null}
        width={500}
      >
        <Form
          form={form}
          layout="vertical"
          onFinish={onFinish}
          autoComplete="off"
        >
          {editingUser ? (
            <Form.Item<FieldType>
              label="用户名"
              name="username"
              rules={[
                { required: true, message: '请输入用户名' },
                { min: 3, message: '用户名至少 3 个字符' },
                { pattern: /^[a-zA-Z0-9_-]+$/, message: '仅支持字母、数字、下划线和短横线' },
              ]}
            >
              <Input placeholder="请输入用户名" />
            </Form.Item>
          ) : (
            <CreateUserFields />
          )}

          <Form.Item<FieldType>
            label="邮箱"
            name="email"
            rules={[
              { type: 'email', message: '请输入有效的邮箱地址' },
            ]}
          >
            <Input placeholder="请输入邮箱（可选）" />
          </Form.Item>

          <Form.Item<FieldType>
            label="角色"
            name="role"
            rules={[{ required: true, message: '请选择角色' }]}
            initialValue="user"
          >
            <Select disabled={!isSuperAdmin && editingUser?.role === 'super_admin'}>
              <Select.Option value="user">普通用户</Select.Option>
              <Select.Option value="admin">管理员</Select.Option>
              {isSuperAdmin && <Select.Option value="super_admin">超级管理员</Select.Option>}
            </Select>
          </Form.Item>

          <Form.Item<FieldType>
            label="状态"
            name="is_active"
            valuePropName="checked"
            initialValue={true}
          >
            <Switch checkedChildren="正常" unCheckedChildren="禁用" />
          </Form.Item>

          <Form.Item style={{ marginBottom: 0, marginTop: 24, paddingTop: 16, borderTop: '1px solid var(--border-subtle)' }}>
            <Space style={{ width: '100%', justifyContent: 'flex-end' }}>
              <Button
                onClick={() => {
                  setIsModalOpen(false)
                  form.resetFields()
                }}
              >
                取消
              </Button>
              <Button type="primary" htmlType="submit" loading={createMutation.isPending || updateMutation.isPending}>
                {editingUser ? '保存' : '创建'}
              </Button>
            </Space>
          </Form.Item>
        </Form>
      </Modal>

      {/* 重置密码弹窗 */}
      <ResetPasswordModal
        open={resetPasswordModalOpen}
        userId={resetPasswordUserId}
        username={resetPasswordUsername}
        onClose={() => setResetPasswordModalOpen(false)}
        onSuccess={() => {}}
      />

      {/* 批量导入用户弹窗 */}
      <ImportUsersModal
        open={isImportModalOpen}
        onClose={() => setIsImportModalOpen(false)}
      />
    </div>
  )
}

export default UserManagement
