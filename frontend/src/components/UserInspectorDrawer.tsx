import React, { useEffect, useMemo, useState } from 'react'
import {
  Alert,
  App,
  Button,
  Drawer,
  Form,
  Input,
  Space,
  Tabs,
  Tooltip,
} from 'antd'
import {
  DeleteOutlined,
  LockOutlined,
  PoweroffOutlined,
  UserOutlined,
} from '@ant-design/icons'
import { useUpdateUser } from '../hooks/useUsers'
import type { User, UserUpdate } from '../services/users'
import { responseErrorText } from '../utils/requestError'
import { formatTimezone, fromTimezoneNow } from '../utils/timezone'
import {
  getRoleMeta,
  getUserActionGuards,
  normalizeOptionalField,
} from '../pages/userManagementUtils'
import UserAvatar from './UserAvatar'
import '../pages/UserManagement.css'

type InspectorTabKey = 'profile' | 'security'

interface UserInspectorDrawerProps {
  open: boolean
  user: User | null
  allUsers: User[]
  currentUser: Pick<User, 'id' | 'username' | 'role'> | null | undefined
  onRequestStatus: (user: User) => void
  onClose: () => void
  onOpenResetPassword: (user: User) => void
  onRequestDelete: (user: User) => void
}

interface ProfileFormValues {
  email: string
  phone: string
}

const UserInspectorDrawer: React.FC<UserInspectorDrawerProps> = ({
  open,
  user,
  allUsers,
  currentUser,
  onRequestStatus,
  onClose,
  onOpenResetPassword,
  onRequestDelete,
}) => {
  const { message, modal } = App.useApp()
  const [form] = Form.useForm<ProfileFormValues>()
  const [activeTab, setActiveTab] = useState<InspectorTabKey>('profile')
  const [isDirty, setIsDirty] = useState(false)

  const updateMutation = useUpdateUser()

  useEffect(() => {
    if (open && user) {
      form.setFieldsValue({
        email: user.email ?? '',
        phone: user.phone ?? '',
      })
      setIsDirty(false)
    }
  }, [open, user, form])

  const guards = useMemo(() => {
    if (!user) return null
    return getUserActionGuards(user, currentUser, allUsers)
  }, [user, currentUser, allUsers])

  const roleMeta = user ? getRoleMeta(user.role) : null

  const computeDirty = (values: Partial<ProfileFormValues>) => {
    if (!user) return false
    const nextEmail = normalizeOptionalField(values.email)
    const nextPhone = normalizeOptionalField(values.phone)

    return (
      nextEmail !== normalizeOptionalField(user.email) ||
      nextPhone !== normalizeOptionalField(user.phone)
    )
  }

  const handleRequestClose = () => {
    if (updateMutation.isPending) return
    if (isDirty) {
      modal.confirm({
        title: '放弃未保存的更改？',
        content: '当前资料有尚未保存的修改，关闭面板后将丢失。',
        okText: '放弃更改',
        okButtonProps: { danger: true },
        cancelText: '继续编辑',
        onOk: () => {
          setIsDirty(false)
          onClose()
        },
      })
      return
    }
    onClose()
  }

  const executeUpdate = (targetUser: User, values: ProfileFormValues) => {
    const payload: UserUpdate = {
      email: normalizeOptionalField(values.email),
      phone: normalizeOptionalField(values.phone),
    }

    updateMutation.mutate(
      { userId: targetUser.id, data: payload },
      {
        onSuccess: () => {
          message.success(`成员 ${targetUser.username} 资料已更新`)
          setIsDirty(false)
        },
        onError: (error) => {
          message.error(responseErrorText(error) || '更新成员资料失败')
        },
      },
    )
  }

  const handleSaveProfile = (values: ProfileFormValues) => {
    if (user && guards?.canEdit) executeUpdate(user, values)
  }

  return (
    <Drawer
      open={open}
      onClose={handleRequestClose}
      width={560}
      destroyOnHidden
      maskClosable={!updateMutation.isPending}
      keyboard={!updateMutation.isPending}
      title={
        user && roleMeta ? (
          <div className="um-drawer-header">
            <UserAvatar
              size={42}
              className={`um-avatar um-avatar--lg um-avatar--${roleMeta.tone}`}
              username={user.username}
              avatarUrl={user.avatar_url || user.github_avatar_url}
            />
            <div className="um-drawer-header__copy">
              <div className="um-drawer-header__title-row">
                <span className="um-drawer-header__name">{user.username}</span>
                {guards?.isSelf && <span className="um-self-badge">当前账号</span>}
              </div>
              <div className="um-drawer-header__meta">
                <span className={`um-pill um-pill--${roleMeta.tone}`}>{roleMeta.label}</span>
                <span
                  className={`um-pill ${
                    user.is_active ? 'um-pill--success' : 'um-pill--muted'
                  }`}
                >
                  <span className="um-status-dot" aria-hidden="true" />
                  {user.is_active ? '正常' : '已禁用'}
                </span>
                <span className="um-member-id">#{user.id}</span>
              </div>
            </div>
          </div>
        ) : (
          '成员详情'
        )
      }
      footer={
        user && activeTab === 'profile' ? (
          <div className="um-drawer-footer">
            <span className="um-drawer-dirty-hint">
              {isDirty ? '有未保存的更改' : ''}
            </span>
            <Space>
              <Button onClick={handleRequestClose} disabled={updateMutation.isPending}>
                取消
              </Button>
              <Button
                type="primary"
                onClick={() => form.submit()}
                loading={updateMutation.isPending}
                disabled={!isDirty || !guards?.canEdit}
              >
                保存更改
              </Button>
            </Space>
          </div>
        ) : null
      }
    >
      {user && guards && (
        <Tabs
          activeKey={activeTab}
          onChange={(key) => setActiveTab(key as InspectorTabKey)}
          items={[
            {
              key: 'profile',
              label: (
                <span>
                  <UserOutlined /> 成员资料
                </span>
              ),
              children: (
                <Form<ProfileFormValues>
                  form={form}
                  layout="vertical"
                  onFinish={handleSaveProfile}
                  onValuesChange={(_changed, allValues) => setIsDirty(computeDirty(allValues))}
                  autoComplete="off"
                  requiredMark="optional"
                >
                  {!guards.canEdit && guards.editDisabledReason && (
                    <Alert
                      type="warning"
                      showIcon
                      className="um-inline-alert"
                      message={guards.editDisabledReason}
                    />
                  )}

                  <Form.Item label="用户名">
                    <Input value={user.username} readOnly />
                  </Form.Item>

                  <Form.Item<ProfileFormValues>
                    label="邮箱"
                    name="email"
                    rules={[
                      { type: 'email', message: '请输入有效的邮箱地址' },
                      { max: 100, message: '邮箱长度不能超过 100 个字符' },
                    ]}
                  >
                    <Input
                      type="email"
                      disabled={!guards.canEdit}
                      placeholder="未绑定邮箱（留空保存可清除）"
                      autoComplete="email"
                      autoCapitalize="none"
                      spellCheck={false}
                      allowClear
                    />
                  </Form.Item>

                  <Form.Item<ProfileFormValues>
                    label="联系电话"
                    name="phone"
                    rules={[{ max: 32, message: '联系电话最多 32 个字符' }]}
                  >
                    <Input
                      disabled={!guards.canEdit}
                      placeholder="未绑定电话（留空保存可清除）"
                      autoComplete="tel"
                      allowClear
                    />
                  </Form.Item>
                </Form>
              ),
            },
            {
              key: 'security',
              label: (
                <span>
                  <LockOutlined /> 安全与危险区
                </span>
              ),
              children: (
                <div className="um-drawer-section">
                  <div className="um-inset-card">
                    <div className="um-inset-row__title">账号元数据</div>
                    <div className="um-meta-grid">
                      <div className="um-meta-item">
                        <span className="um-meta-item__label">成员 ID</span>
                        <span className="um-meta-item__value">#{user.id}</span>
                      </div>
                      <div className="um-meta-item">
                        <span className="um-meta-item__label">创建时间</span>
                        <span className="um-meta-item__value">
                          {formatTimezone(user.created_at)}
                          {fromTimezoneNow(user.created_at)
                            ? `（${fromTimezoneNow(user.created_at)}）`
                            : ''}
                        </span>
                      </div>
                      <div className="um-meta-item">
                        <span className="um-meta-item__label">绑定邮箱</span>
                        <span className="um-meta-item__value">{user.email || '未绑定'}</span>
                      </div>
                      <div className="um-meta-item">
                        <span className="um-meta-item__label">联系电话</span>
                        <span className="um-meta-item__value">{user.phone || '未绑定'}</span>
                      </div>
                      <div className="um-meta-item">
                        <span className="um-meta-item__label">GitHub 账号</span>
                        <span className="um-meta-item__value">
                          {user.github_login ? `@${user.github_login}` : '未绑定'}
                        </span>
                      </div>
                    </div>
                  </div>

                  <div className="um-inset-card">
                    <div className="um-inset-row">
                      <div className="um-inset-row__copy">
                        <span className="um-inset-row__title">重置登录密码</span>
                        <span className="um-inset-row__desc">
                          {guards.resetPasswordDisabledReason ??
                            '为该成员设置新的临时登录密码'}
                        </span>
                      </div>
                      <Tooltip title={guards.resetPasswordDisabledReason ?? undefined}>
                        <span>
                          <Button
                            icon={<LockOutlined />}
                            disabled={!guards.canResetPassword}
                            onClick={() => onOpenResetPassword(user)}
                          >
                            重置密码
                          </Button>
                        </span>
                      </Tooltip>
                    </div>
                  </div>

                  <div className="um-inset-card um-inset-card--danger">
                    <div className="um-inset-row__title">危险操作</div>

                    <div className="um-inset-row">
                      <div className="um-inset-row__copy">
                        <span className="um-inset-row__title">
                          {user.is_active ? '禁用账号（推荐）' : '重新启用账号'}
                        </span>
                        <span className="um-inset-row__desc">
                          {guards.toggleActiveDisabledReason ??
                            (user.is_active
                              ? '立即阻断登录与令牌刷新，保留关联记录且可随时恢复'
                              : '恢复该成员的正常登录与平台访问能力')}
                        </span>
                      </div>
                      <Tooltip title={guards.toggleActiveDisabledReason ?? undefined}>
                        <span>
                          <Button
                            icon={<PoweroffOutlined />}
                            danger={user.is_active}
                            disabled={!guards.canToggleActive}
                            loading={updateMutation.isPending}
                            onClick={() => onRequestStatus(user)}
                          >
                            {user.is_active ? '禁用账号' : '启用账号'}
                          </Button>
                        </span>
                      </Tooltip>
                    </div>

                    <hr className="um-danger-divider" />

                    <div className="um-inset-row">
                      <div className="um-inset-row__copy">
                        <span className="um-inset-row__title">永久删除账号</span>
                        <span className="um-inset-row__desc">
                          {guards.deleteDisabledReason ??
                            '操作不可撤销，删除前需二次输入用户名确认'}
                        </span>
                      </div>
                      <Tooltip title={guards.deleteDisabledReason ?? undefined}>
                        <span>
                          <Button
                            danger
                            type="primary"
                            icon={<DeleteOutlined />}
                            disabled={!guards.canDelete}
                            onClick={() => onRequestDelete(user)}
                          >
                            永久删除
                          </Button>
                        </span>
                      </Tooltip>
                    </div>
                  </div>
                </div>
              ),
            },
          ]}
        />
      )}
    </Drawer>
  )
}

export default UserInspectorDrawer
