import React, { useEffect, useMemo, useState } from 'react'
import { useMutation, useQueryClient } from '@tanstack/react-query'
import {
  Alert,
  App,
  Button,
  Drawer,
  Form,
  Input,
  Radio,
  Space,
  Switch,
  Tabs,
  Tooltip,
} from 'antd'
import {
  CheckCircleOutlined,
  DeleteOutlined,
  LockOutlined,
  MinusCircleOutlined,
  PoweroffOutlined,
  SafetyOutlined,
  UserOutlined,
} from '@ant-design/icons'
import { useUpdateUser } from '../hooks/useUsers'
import type { User, UserUpdate } from '../services/users'
import {
  createAdminPermission,
  getWorkflowActionError,
  updateUserPermissions,
  type WorkflowActionPermission,
} from '../services/workflowActions'
import { responseErrorText } from '../utils/requestError'
import { formatTimezone, fromTimezoneNow } from '../utils/timezone'
import {
  canSaveUserChanges,
  getEscalationNotice,
  getRoleCapabilities,
  getRoleMeta,
  getUserActionGuards,
  getUserInitials,
  normalizeOptionalField,
  ROLE_OPTIONS,
  USERNAME_REGEX,
} from '../pages/userManagementUtils'
import '../pages/UserManagement.css'

export type InspectorTabKey = 'profile' | 'permissions' | 'security'

interface UserInspectorDrawerProps {
  open: boolean
  user: User | null
  allUsers: User[]
  currentUser: Pick<User, 'id' | 'username' | 'role'> | null | undefined
  actionsPermission: WorkflowActionPermission | null
  actionsPermissionLoading?: boolean
  initialTab?: InspectorTabKey
  onClose: () => void
  onOpenResetPassword: (user: User) => void
  onRequestDelete: (user: User) => void
}

interface ProfileFormValues {
  username: string
  email: string
  phone: string
  role: string
  is_active: boolean
}

const UserInspectorDrawer: React.FC<UserInspectorDrawerProps> = ({
  open,
  user,
  allUsers,
  currentUser,
  actionsPermission,
  actionsPermissionLoading = false,
  initialTab = 'profile',
  onClose,
  onOpenResetPassword,
  onRequestDelete,
}) => {
  const { message, modal } = App.useApp()
  const queryClient = useQueryClient()
  const [form] = Form.useForm<ProfileFormValues>()
  const [activeTab, setActiveTab] = useState<InspectorTabKey>(initialTab)
  const [isDirty, setIsDirty] = useState(false)

  const updateMutation = useUpdateUser()

  const actionsToggleMutation = useMutation({
    mutationFn: async ({
      targetUsername,
      nextEnabled,
      hasRecord,
    }: {
      targetUsername: string
      nextEnabled: boolean
      hasRecord: boolean
    }) => {
      if (nextEnabled && !hasRecord) {
        await createAdminPermission({
          usernames: [targetUsername],
          actions_permission: true,
        })
      } else {
        await updateUserPermissions(targetUsername, nextEnabled)
      }
    },
    onSuccess: (_data, variables) => {
      message.success(
        variables.nextEnabled
          ? `已为 ${variables.targetUsername} 授予 Actions 操作权限`
          : `已取消 ${variables.targetUsername} 的 Actions 操作权限`,
      )
      void queryClient.invalidateQueries({ queryKey: ['workflow-action-admin-permissions'] })
      void queryClient.invalidateQueries({ queryKey: ['workflow-actions-permission'] })
    },
    onError: (error) => {
      message.error(getWorkflowActionError(error) || '更新 Actions 权限失败')
    },
  })

  useEffect(() => {
    if (open) {
      setActiveTab(initialTab)
    }
  }, [open, initialTab, user?.id])

  useEffect(() => {
    if (open && user) {
      form.setFieldsValue({
        username: user.username,
        email: user.email ?? '',
        phone: user.phone ?? '',
        role: user.role,
        is_active: user.is_active,
      })
      setIsDirty(false)
    }
  }, [open, user, form])

  const guards = useMemo(() => {
    if (!user) return null
    return getUserActionGuards(user, currentUser, allUsers)
  }, [user, currentUser, allUsers])

  const watchedRole = Form.useWatch('role', form) ?? user?.role ?? 'user'
  const roleMeta = user ? getRoleMeta(user.role) : null
  const escalationNotice = user ? getEscalationNotice(user.role, watchedRole) : null
  const capabilities = useMemo(
    () => (user ? getRoleCapabilities(user.role) : []),
    [user],
  )

  const computeDirty = (values: Partial<ProfileFormValues>) => {
    if (!user) return false
    const nextUsername = (values.username ?? '').trim()
    const nextEmail = normalizeOptionalField(values.email)
    const nextPhone = normalizeOptionalField(values.phone)
    const nextRole = values.role ?? user.role
    const nextActive = values.is_active ?? user.is_active

    return (
      nextUsername !== user.username ||
      nextEmail !== normalizeOptionalField(user.email) ||
      nextPhone !== normalizeOptionalField(user.phone) ||
      nextRole !== user.role ||
      nextActive !== user.is_active
    )
  }

  const handleRequestClose = () => {
    if (updateMutation.isPending) return
    if (isDirty) {
      modal.confirm({
        title: '放弃未保存的更改？',
        content: '当前资料或角色有尚未保存的修改，关闭面板后将丢失。',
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
      username: values.username.trim(),
      email: normalizeOptionalField(values.email),
      phone: normalizeOptionalField(values.phone),
      role: values.role,
      is_active: values.is_active,
    }

    updateMutation.mutate(
      { userId: targetUser.id, data: payload },
      {
        onSuccess: () => {
          message.success(`成员 ${payload.username} 资料已更新`)
          setIsDirty(false)
        },
        onError: (error) => {
          message.error(responseErrorText(error) || '更新成员资料失败')
        },
      },
    )
  }

  const handleSaveProfile = (values: ProfileFormValues) => {
    if (!user) return
    const check = canSaveUserChanges(
      user,
      { role: values.role, is_active: values.is_active },
      currentUser,
      allUsers,
    )
    if (!check.allowed) {
      message.error(check.reason || '当前操作受安全策略保护')
      return
    }

    if (user.role !== 'super_admin' && values.role === 'super_admin') {
      modal.confirm({
        title: `确认将 ${user.username} 提升为超级管理员？`,
        content: '超级管理员拥有全站系统配置、成员管理与删除账号权限。请确认该授权符合最小权限原则。',
        okText: '确认授予',
        cancelText: '取消',
        onOk: () => executeUpdate(user, values),
      })
      return
    }

    executeUpdate(user, values)
  }

  const handleQuickToggleActive = () => {
    if (!user || !guards?.canToggleActive) return
    const nextActive = !user.is_active
    const run = () => {
      updateMutation.mutate(
        { userId: user.id, data: { is_active: nextActive } },
        {
          onSuccess: () => {
            message.success(
              nextActive ? `已启用成员 ${user.username}` : `已禁用成员 ${user.username}`,
            )
            form.setFieldValue('is_active', nextActive)
            setIsDirty(false)
          },
          onError: (error) => {
            message.error(responseErrorText(error) || '切换账号状态失败')
          },
        },
      )
    }

    if (!nextActive) {
      modal.confirm({
        title: `禁用成员 ${user.username}？`,
        content: '禁用后该账号将无法登录或刷新令牌，历史数据保留，可随时重新启用。',
        okText: '确认禁用',
        okButtonProps: { danger: true },
        cancelText: '取消',
        onOk: run,
      })
    } else {
      run()
    }
  }

  const isActorSuperAdmin = currentUser?.role === 'super_admin'
  const actionsEnabled = Boolean(actionsPermission?.actions_permission)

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
            <span className={`um-avatar um-avatar--lg um-avatar--${roleMeta.tone}`} aria-hidden="true">
              {getUserInitials(user.username)}
            </span>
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
                  <UserOutlined /> 资料与角色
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

                  <Form.Item<ProfileFormValues>
                    label="用户名"
                    name="username"
                    rules={[
                      { required: true, message: '请输入用户名' },
                      { min: 3, message: '用户名至少 3 个字符' },
                      { max: 50, message: '用户名最多 50 个字符' },
                      { pattern: USERNAME_REGEX, message: '仅支持字母、数字、下划线和短横线' },
                    ]}
                  >
                    <Input
                      disabled={!guards.canEdit}
                      autoComplete="username"
                      autoCapitalize="none"
                      spellCheck={false}
                    />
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

                  <Form.Item<ProfileFormValues>
                    label="平台角色"
                    name="role"
                    extra={guards.roleDisabledReason ?? undefined}
                    rules={[{ required: true, message: '请选择角色' }]}
                  >
                    <Radio.Group
                      className="um-role-cards"
                      disabled={!guards.canChangeRole}
                    >
                      {ROLE_OPTIONS.map((option) => {
                        const optionDisabled =
                          !guards.canChangeRole ||
                          (option.value === 'super_admin' && !isActorSuperAdmin)
                        const selected = watchedRole === option.value
                        return (
                          <label
                            key={option.value}
                            className={`um-role-card${selected ? ' is-selected' : ''}${
                              optionDisabled ? ' is-disabled' : ''
                            }`}
                          >
                            <Radio
                              value={option.value}
                              disabled={optionDisabled}
                              className="um-role-card__radio"
                            />
                            <span className="um-role-card__body">
                              <span className="um-role-card__head">
                                <span className="um-role-card__title">{option.label}</span>
                                <span className={`um-pill um-pill--${option.tone}`}>
                                  {option.shortLabel}
                                </span>
                              </span>
                              <span className="um-role-card__summary">{option.summary}</span>
                            </span>
                          </label>
                        )
                      })}
                    </Radio.Group>
                  </Form.Item>

                  {escalationNotice && (
                    <Alert
                      type={escalationNotice.level}
                      showIcon
                      className="um-inline-alert"
                      message={escalationNotice.title}
                      description={escalationNotice.description}
                    />
                  )}

                  <div className="um-inset-card">
                    <div className="um-inset-row">
                      <div className="um-inset-row__copy">
                        <span className="um-inset-row__title">账号状态</span>
                        <span className="um-inset-row__desc">
                          {guards.toggleActiveDisabledReason ??
                            '禁用后该账号无法登录或刷新令牌，可随时恢复'}
                        </span>
                      </div>
                      <Tooltip title={guards.toggleActiveDisabledReason ?? undefined}>
                        <span>
                          <Form.Item<ProfileFormValues>
                            name="is_active"
                            valuePropName="checked"
                            noStyle
                          >
                            <Switch
                              checkedChildren="正常"
                              unCheckedChildren="禁用"
                              disabled={!guards.canToggleActive}
                              aria-label="切换账号启用状态"
                            />
                          </Form.Item>
                        </span>
                      </Tooltip>
                    </div>
                  </div>
                </Form>
              ),
            },
            {
              key: 'permissions',
              label: (
                <span>
                  <SafetyOutlined /> 权限清单
                </span>
              ),
              children: (
                <div className="um-drawer-section">
                  <div className="um-inset-card">
                    <div className="um-inset-row">
                      <div className="um-inset-row__copy">
                        <span className="um-inset-row__title">Actions 模块操作权限</span>
                        <span className="um-inset-row__desc">
                          {actionsEnabled && actionsPermission
                            ? `由 ${actionsPermission.granted_by} 授权于 ${formatTimezone(
                                actionsPermission.created_at,
                              )}`
                            : '开启后允许触发与管理 Actions 工作流；仅浏览日志无需授权'}
                        </span>
                      </div>
                      <Switch
                        checked={actionsEnabled}
                        loading={actionsToggleMutation.isPending || actionsPermissionLoading}
                        checkedChildren="已授权"
                        unCheckedChildren="未授权"
                        aria-label={`切换 ${user.username} 的 Actions 模块操作权限`}
                        onChange={(checked) =>
                          actionsToggleMutation.mutate({
                            targetUsername: user.username,
                            nextEnabled: checked,
                            hasRecord: actionsPermission !== null,
                          })
                        }
                      />
                    </div>
                  </div>

                  <div>
                    <div
                      className="um-inset-row__title"
                      style={{ marginBottom: 8 }}
                    >
                      角色基础能力（{roleMeta?.label}）
                    </div>
                    <ul className="um-cap-list">
                      {capabilities.map((cap) => (
                        <li
                          key={cap.key}
                          className={`um-cap-item${cap.granted ? '' : ' is-ungranted'}`}
                        >
                          {cap.granted ? (
                            <CheckCircleOutlined
                              className="um-cap-item__icon um-cap-item__icon--granted"
                              aria-label="已拥有"
                            />
                          ) : (
                            <MinusCircleOutlined
                              className="um-cap-item__icon um-cap-item__icon--ungranted"
                              aria-label="无此权限"
                            />
                          )}
                          <div className="um-cap-item__copy">
                            <span className="um-cap-item__title">{cap.title}</span>
                            <span className="um-cap-item__desc">{cap.description}</span>
                          </div>
                        </li>
                      ))}
                    </ul>
                  </div>
                </div>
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
                            onClick={handleQuickToggleActive}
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
