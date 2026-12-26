import { useCallback, useEffect, useMemo, useRef, useState } from 'react'
import type { Key } from 'react'
import { useSearchParams } from 'react-router-dom'
import { useQuery, useQueryClient } from '@tanstack/react-query'
import {
  Alert,
  App,
  Button,
  Dropdown,
  Input,
  Modal,
  Select,
  Table,
  Tooltip,
} from 'antd'
import type { MenuProps, TableProps } from 'antd'
import {
  CheckCircleOutlined,
  DeleteOutlined,
  DownOutlined,
  EditOutlined,
  LockOutlined,
  MoreOutlined,
  PlusOutlined,
  PoweroffOutlined,
  ReloadOutlined,
  SafetyOutlined,
  ThunderboltOutlined,
  UploadOutlined,
  UserSwitchOutlined,
} from '@ant-design/icons'
import { useUsers, useUpdateUser, useDeleteUser } from '../hooks/useUsers'
import { useCurrentUser } from '../hooks/useCurrentUser'
import { updateUser as updateUserApi } from '../services/users'
import type { User } from '../services/users'
import {
  createAdminPermission,
  getAdminPermissions,
  getWorkflowActionError,
  type WorkflowActionPermission,
} from '../services/workflowActions'
import { responseErrorText } from '../utils/requestError'
import { formatTimezone, fromTimezoneNow } from '../utils/timezone'
import { LoadingState, RefreshProgress } from '../components/LoadingFeedback'
import ResetPasswordModal from '../components/ResetPasswordModal'
import ImportUsersModal from '../components/ImportUsersModal'
import CreateUserModal from '../components/CreateUserModal'
import UserInspectorDrawer, { type InspectorTabKey } from '../components/UserInspectorDrawer'
import {
  buildUserFilterSearchParams,
  compareUsersByCreatedAt,
  compareUsersByRole,
  compareUsersByStatus,
  compareUsersByUsername,
  filterUsers,
  getRoleMeta,
  getUserActionGuards,
  getUserInitials,
  parseUserFilterParams,
  validateBulkAction,
  type ActionsPermissionFilter,
  type BulkActionType,
  type RoleFilter,
  type StatusFilter,
  type UserFilters,
} from './userManagementUtils'
import '../components/Modal.css'
import './UserManagement.css'

function UserManagement() {
  const { message, modal } = App.useApp()
  const queryClient = useQueryClient()
  const [searchParams, setSearchParams] = useSearchParams()

  const parsedFilters = useMemo(() => parseUserFilterParams(searchParams), [searchParams])
  const [searchInput, setSearchInput] = useState(parsedFilters.q)

  // Keep search input synchronized on external deep-links or browser navigation
  useEffect(() => {
    setSearchInput((prev) => (prev === parsedFilters.q ? prev : parsedFilters.q))
  }, [parsedFilters.q])

  const updateFilters = useCallback(
    (patch: Partial<UserFilters>) => {
      const next: UserFilters = {
        q: patch.q !== undefined ? patch.q : searchInput,
        role: patch.role !== undefined ? patch.role : parsedFilters.role,
        status: patch.status !== undefined ? patch.status : parsedFilters.status,
        actions: patch.actions !== undefined ? patch.actions : parsedFilters.actions,
      }
      if (patch.q !== undefined) {
        setSearchInput(patch.q)
      }
      setSearchParams(buildUserFilterSearchParams(next), { replace: true })
    },
    [parsedFilters, searchInput, setSearchParams],
  )

  const resetFilters = useCallback(() => {
    setSearchInput('')
    setSearchParams(new URLSearchParams(), { replace: true })
  }, [setSearchParams])

  // Modals & Inspector Drawer state
  const [isCreateModalOpen, setIsCreateModalOpen] = useState(false)
  const [isImportModalOpen, setIsImportModalOpen] = useState(false)
  const [inspectorUserId, setInspectorUserId] = useState<number | null>(null)
  const [inspectorInitialTab, setInspectorInitialTab] = useState<InspectorTabKey>('profile')

  const [resetTarget, setResetTarget] = useState<{ id: number; username: string } | null>(null)
  const [deleteTarget, setDeleteTarget] = useState<User | null>(null)
  const [deleteConfirmText, setDeleteConfirmText] = useState('')
  const cancelDeleteBtnRef = useRef<HTMLButtonElement>(null)

  // Selection & per-row pending tracking
  const [selectedRowKeys, setSelectedRowKeys] = useState<Key[]>([])
  const [pendingRowId, setPendingRowId] = useState<number | null>(null)
  const [bulkActionPending, setBulkActionPending] = useState<BulkActionType | null>(null)

  const {
    data: users,
    isLoading,
    isFetching,
    isError,
    error,
    refetch: refetchUsers,
  } = useUsers()
  const { data: currentUser } = useCurrentUser()
  const updateMutation = useUpdateUser()
  const deleteMutation = useDeleteUser()

  const isSuperAdmin = currentUser?.role === 'super_admin'
  const canReadPermissions = isSuperAdmin || currentUser?.role === 'admin'

  const permissionsQuery = useQuery({
    queryKey: ['workflow-action-admin-permissions'],
    queryFn: getAdminPermissions,
    enabled: canReadPermissions,
  })

  const { actionsPermMap, actionsGrantedSet } = useMemo(() => {
    const map = new Map<string, WorkflowActionPermission>()
    const granted = new Set<string>()
    for (const item of permissionsQuery.data ?? []) {
      const key = item.username.toLowerCase()
      map.set(key, item)
      if (item.actions_permission) {
        granted.add(key)
      }
    }
    return { actionsPermMap: map, actionsGrantedSet: granted }
  }, [permissionsQuery.data])

  const allUsers = useMemo(() => users ?? [], [users])

  // Prune stale selections whenever user list changes
  useEffect(() => {
    if (selectedRowKeys.length === 0) return
    const validIds = new Set(allUsers.map((u) => u.id))
    const next = selectedRowKeys.filter((key) => validIds.has(Number(key)))
    if (next.length !== selectedRowKeys.length) {
      setSelectedRowKeys(next)
    }
  }, [allUsers, selectedRowKeys])

  // Focus Cancel button by default when delete confirmation modal opens
  useEffect(() => {
    if (!deleteTarget) return
    const frame = window.requestAnimationFrame(() => {
      cancelDeleteBtnRef.current?.focus()
    })
    return () => window.cancelAnimationFrame(frame)
  }, [deleteTarget])

  const activeFilters: UserFilters = useMemo(
    () => ({
      q: searchInput,
      role: parsedFilters.role,
      status: parsedFilters.status,
      actions: parsedFilters.actions,
    }),
    [searchInput, parsedFilters.role, parsedFilters.status, parsedFilters.actions],
  )

  const hasActiveFilters =
    Boolean(activeFilters.q.trim()) ||
    activeFilters.role !== 'all' ||
    activeFilters.status !== 'all' ||
    activeFilters.actions !== 'all'

  const filteredUsers = useMemo(
    () => filterUsers(allUsers, activeFilters, actionsGrantedSet),
    [allUsers, activeFilters, actionsGrantedSet],
  )

  const selectedUsers = useMemo(() => {
    if (selectedRowKeys.length === 0) return []
    const keySet = new Set(selectedRowKeys.map(Number))
    return allUsers.filter((user) => keySet.has(user.id))
  }, [allUsers, selectedRowKeys])

  const inspectedUser = useMemo(
    () => (inspectorUserId == null ? null : allUsers.find((u) => u.id === inspectorUserId) ?? null),
    [allUsers, inspectorUserId],
  )

  const inspectedUserActionsPerm = useMemo(() => {
    if (!inspectedUser) return null
    return actionsPermMap.get(inspectedUser.username.toLowerCase()) ?? null
  }, [inspectedUser, actionsPermMap])

  const deleteTargetGuards = useMemo(
    () => (deleteTarget ? getUserActionGuards(deleteTarget, currentUser, allUsers) : null),
    [deleteTarget, currentUser, allUsers],
  )

  const openInspector = useCallback((user: User, tab: InspectorTabKey = 'profile') => {
    setInspectorInitialTab(tab)
    setInspectorUserId(user.id)
  }, [])

  const handleRefresh = () => {
    void refetchUsers()
    if (canReadPermissions) {
      void permissionsQuery.refetch()
    }
  }

  const handleToggleRowActive = (user: User) => {
    const guards = getUserActionGuards(user, currentUser, allUsers)
    if (!guards.canToggleActive) {
      message.warning(guards.toggleActiveDisabledReason || '当前账号受保护')
      return
    }
    const nextActive = !user.is_active
    const run = () => {
      setPendingRowId(user.id)
      updateMutation.mutate(
        { userId: user.id, data: { is_active: nextActive } },
        {
          onSuccess: () => {
            message.success(
              nextActive ? `已启用成员 ${user.username}` : `已禁用成员 ${user.username}`,
            )
          },
          onError: (err) => {
            message.error(responseErrorText(err) || '切换账号状态失败')
          },
          onSettled: () => {
            setPendingRowId(null)
          },
        },
      )
    }

    if (!nextActive) {
      modal.confirm({
        title: `禁用成员 ${user.username}？`,
        content: '禁用后该账号将无法登录或刷新令牌，历史记录保留且可随时重新启用。',
        okText: '确认禁用',
        okButtonProps: { danger: true },
        cancelText: '取消',
        onOk: run,
      })
    } else {
      run()
    }
  }

  const openDeleteConfirm = (user: User) => {
    const guards = getUserActionGuards(user, currentUser, allUsers)
    if (!guards.canDelete) {
      message.warning(guards.deleteDisabledReason || '当前账号受保护，不可删除')
      return
    }
    setDeleteConfirmText('')
    setDeleteTarget(user)
  }

  const closeDeleteConfirm = () => {
    if (deleteMutation.isPending) return
    setDeleteTarget(null)
    setDeleteConfirmText('')
  }

  const handleDisableInsteadOfDelete = () => {
    if (!deleteTarget) return
    const target = deleteTarget
    setPendingRowId(target.id)
    updateMutation.mutate(
      { userId: target.id, data: { is_active: false } },
      {
        onSuccess: () => {
          message.success(`已禁用成员 ${target.username}（账号数据已保留）`)
          setDeleteTarget(null)
          setDeleteConfirmText('')
        },
        onError: (err) => {
          message.error(responseErrorText(err) || '禁用成员失败')
        },
        onSettled: () => {
          setPendingRowId(null)
        },
      },
    )
  }

  const handleConfirmDelete = () => {
    if (!deleteTarget || deleteConfirmText !== deleteTarget.username) return
    const target = deleteTarget
    setPendingRowId(target.id)
    deleteMutation.mutate(target.id, {
      onSuccess: () => {
        message.success(`成员 ${target.username} 已永久删除`)
        if (inspectorUserId === target.id) {
          setInspectorUserId(null)
        }
        setSelectedRowKeys((prev) => prev.filter((k) => Number(k) !== target.id))
        setDeleteTarget(null)
        setDeleteConfirmText('')
      },
      onError: (err) => {
        message.error(responseErrorText(err) || '删除成员失败')
      },
      onSettled: () => {
        setPendingRowId(null)
      },
    })
  }

  const runBulkAction = async (action: BulkActionType) => {
    const guard = validateBulkAction(selectedUsers, allUsers, currentUser, action)
    if (!guard.allowed) {
      message.error(guard.reason || '当前批量操作被安全策略拦截')
      return
    }

    if (action === 'grant_actions') {
      setBulkActionPending('grant_actions')
      try {
        const result = await createAdminPermission({
          usernames: selectedUsers.map((u) => u.username),
          actions_permission: true,
        })
        void queryClient.invalidateQueries({ queryKey: ['workflow-action-admin-permissions'] })
        void queryClient.invalidateQueries({ queryKey: ['workflow-actions-permission'] })
        message.success(
          result.created_count > 0
            ? `已为 ${result.created_count} 位成员授予 Actions 操作权限${
                result.skipped_count > 0 ? `（${result.skipped_count} 位已有权限）` : ''
              }`
            : '所选成员均已拥有 Actions 操作权限',
        )
        setSelectedRowKeys([])
      } catch (err) {
        message.error(getWorkflowActionError(err) || '批量授予 Actions 权限失败')
      } finally {
        setBulkActionPending(null)
      }
      return
    }

    const executeBatchUpdate = async () => {
      setBulkActionPending(action)
      const succeededIds = new Set<number>()
      const failedNames: string[] = []

      for (const target of selectedUsers) {
        try {
          if (action === 'enable') {
            await updateUserApi(target.id, { is_active: true })
          } else if (action === 'disable') {
            await updateUserApi(target.id, { is_active: false })
          } else if (action === 'set_role_admin') {
            await updateUserApi(target.id, { role: 'admin' })
          } else if (action === 'set_role_user') {
            await updateUserApi(target.id, { role: 'user' })
          }
          succeededIds.add(target.id)
        } catch {
          failedNames.push(target.username)
        }
      }

      await queryClient.invalidateQueries({ queryKey: ['users'] })
      setBulkActionPending(null)

      if (failedNames.length === 0) {
        message.success(`已成功更新 ${succeededIds.size} 位成员`)
        setSelectedRowKeys([])
      } else if (succeededIds.size > 0) {
        message.warning(
          `成功 ${succeededIds.size} 位，失败 ${failedNames.length} 位（${failedNames.join('、')}）`,
        )
        setSelectedRowKeys((prev) => prev.filter((k) => !succeededIds.has(Number(k))))
      } else {
        message.error(`批量更新失败（${failedNames.join('、')}）`)
      }
    }

    if (action === 'disable') {
      modal.confirm({
        title: `确认批量禁用 ${selectedUsers.length} 位成员？`,
        content: '禁用后这些账号将无法登录或刷新令牌，可随时批量恢复启用。',
        okText: '确认禁用',
        okButtonProps: { danger: true },
        cancelText: '取消',
        onOk: executeBatchUpdate,
      })
      return
    }

    if (action === 'set_role_admin' || action === 'set_role_user') {
      const targetRoleLabel = action === 'set_role_admin' ? '管理员' : '社区成员'
      modal.confirm({
        title: `确认将 ${selectedUsers.length} 位成员调整为「${targetRoleLabel}」？`,
        content:
          action === 'set_role_admin'
            ? '调整后这些成员将获得看板配置、通知服务、使用统计及 Actions 授权管理权限。'
            : '调整后这些成员将仅保留常规看板浏览与个人操作权限。',
        okText: '确认调整',
        cancelText: '取消',
        onOk: executeBatchUpdate,
      })
      return
    }

    await executeBatchUpdate()
  }

  const bulkRoleMenuItems: MenuProps['items'] = [
    {
      key: 'set_role_admin',
      label: '设为管理员',
      onClick: () => void runBulkAction('set_role_admin'),
    },
    {
      key: 'set_role_user',
      label: '设为社区成员',
      onClick: () => void runBulkAction('set_role_user'),
    },
  ]

  const columns: TableProps<User>['columns'] = [
    {
      title: '成员',
      dataIndex: 'username',
      key: 'username',
      sorter: compareUsersByUsername,
      render: (_text: string, record: User) => {
        const meta = getRoleMeta(record.role)
        const isSelf = currentUser?.id === record.id
        return (
          <div className="um-member-cell">
            <span className={`um-avatar um-avatar--${meta.tone}`} aria-hidden="true">
              {getUserInitials(record.username)}
            </span>
            <div className="um-member-copy">
              <div className="um-member-primary">
                <button
                  type="button"
                  className="um-user-link"
                  onClick={() => openInspector(record, 'profile')}
                  title={record.username}
                >
                  {record.username}
                </button>
                {isSelf && <span className="um-self-badge">我</span>}
              </div>
              <div className="um-member-secondary">
                <span className="um-member-email" title={record.email || undefined}>
                  {record.email || '未绑定邮箱'}
                </span>
                <span aria-hidden="true">·</span>
                <span className="um-member-id">#{record.id}</span>
              </div>
            </div>
          </div>
        )
      },
    },
    {
      title: '角色',
      dataIndex: 'role',
      key: 'role',
      width: 130,
      sorter: compareUsersByRole,
      render: (role: string) => {
        const meta = getRoleMeta(role)
        return <span className={`um-pill um-pill--${meta.tone}`}>{meta.label}</span>
      },
    },
    {
      title: '状态',
      dataIndex: 'is_active',
      key: 'is_active',
      width: 112,
      sorter: compareUsersByStatus,
      render: (isActive: boolean) => (
        <span className={`um-pill ${isActive ? 'um-pill--success' : 'um-pill--muted'}`}>
          <span className="um-status-dot" aria-hidden="true" />
          {isActive ? '正常' : '已禁用'}
        </span>
      ),
    },
    {
      title: '模块授权',
      key: 'actions_permission',
      width: 124,
      render: (_: unknown, record: User) => {
        const perm = actionsPermMap.get(record.username.toLowerCase())
        if (!perm?.actions_permission) {
          return <span className="um-muted-dash" aria-label="未授权 Actions">—</span>
        }
        return (
          <Tooltip
            title={`由 ${perm.granted_by} 授权于 ${formatTimezone(perm.created_at)}，点击管理`}
          >
            <button
              type="button"
              className="um-perm-trigger"
              onClick={() => openInspector(record, 'permissions')}
              aria-label={`管理 ${record.username} 的 Actions 授权`}
            >
              <ThunderboltOutlined aria-hidden="true" />
              Actions
            </button>
          </Tooltip>
        )
      },
    },
    {
      title: '创建时间',
      dataIndex: 'created_at',
      key: 'created_at',
      width: 152,
      sorter: compareUsersByCreatedAt,
      defaultSortOrder: 'descend',
      render: (date: string) => {
        const full = formatTimezone(date)
        const rel = fromTimezoneNow(date)
        return (
          <Tooltip title={rel ? `${full}（${rel}）` : full}>
            <span className="um-date-cell">{formatTimezone(date, 'YYYY-MM-DD')}</span>
          </Tooltip>
        )
      },
    },
    {
      title: '操作',
      key: 'action',
      width: 112,
      align: 'right',
      render: (_: unknown, record: User) => {
        const guards = getUserActionGuards(record, currentUser, allUsers)
        const rowBusy = pendingRowId === record.id

        const menuItems: MenuProps['items'] = [
          {
            key: 'edit',
            icon: <EditOutlined />,
            label: '编辑资料与角色',
            disabled: !guards.canEdit,
            title: guards.editDisabledReason ?? undefined,
            onClick: () => openInspector(record, 'profile'),
          },
          {
            key: 'permissions',
            icon: <SafetyOutlined />,
            label: '权限与 Actions 授权',
            onClick: () => openInspector(record, 'permissions'),
          },
          {
            key: 'reset-password',
            icon: <LockOutlined />,
            label: '重置密码',
            disabled: !guards.canResetPassword,
            title: guards.resetPasswordDisabledReason ?? undefined,
            onClick: () => setResetTarget({ id: record.id, username: record.username }),
          },
          {
            key: 'toggle-active',
            icon: <PoweroffOutlined />,
            label: record.is_active ? '禁用账号' : '启用账号',
            disabled: !guards.canToggleActive,
            title: guards.toggleActiveDisabledReason ?? undefined,
            onClick: () => handleToggleRowActive(record),
          },
          { type: 'divider' },
          {
            key: 'delete',
            icon: <DeleteOutlined />,
            label: '永久删除',
            danger: true,
            disabled: !guards.canDelete,
            title: guards.deleteDisabledReason ?? undefined,
            onClick: () => openDeleteConfirm(record),
          },
        ]

        return (
          <div className="um-row-actions">
            <Button
              type="link"
              size="small"
              onClick={() => openInspector(record, 'profile')}
              aria-label={`查看成员 ${record.username} 详情`}
            >
              详情
            </Button>
            <Dropdown
              menu={{ items: menuItems }}
              trigger={['click']}
              placement="bottomRight"
              disabled={rowBusy}
            >
              <Button
                type="text"
                size="small"
                icon={<MoreOutlined />}
                loading={rowBusy}
                aria-label={`更多操作：${record.username}`}
              />
            </Dropdown>
          </div>
        )
      },
    },
  ]

  const rowSelection: TableProps<User>['rowSelection'] = {
    selectedRowKeys,
    preserveSelectedRowKeys: false,
    onChange: (keys) => setSelectedRowKeys(keys),
    getCheckboxProps: (record) => {
      const guards = getUserActionGuards(record, currentUser, allUsers)
      return {
        disabled: !guards.canBulkSelect,
        'aria-label': `选择成员 ${record.username}`,
      }
    },
    renderCell: (_checked, record, _index, originNode) => {
      const guards = getUserActionGuards(record, currentUser, allUsers)
      if (!guards.canBulkSelect && guards.bulkSelectDisabledReason) {
        return (
          <Tooltip title={guards.bulkSelectDisabledReason}>
            <span>{originNode}</span>
          </Tooltip>
        )
      }
      return originNode
    },
  }

  const isRefreshing = isFetching || permissionsQuery.isFetching

  return (
    <div className="stripe-page-container ws-container-scope ws-stack um-page">
      {/* 页面标题 */}
      <div className="stripe-page-header um-page-header">
        <h1 className="stripe-page-title">用户管理</h1>
        <div className="um-page-header__actions">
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
            onClick={() => setIsCreateModalOpen(true)}
            disabled={!isSuperAdmin}
          >
            新建成员
          </Button>
        </div>
      </div>

      {/* 语义化搜索与筛选命令栏 */}
      <search
        className="ws-command-bar ws-command-bar--subtle um-command-bar"
        aria-label="成员筛选工具栏"
      >
        <div className="ws-command-bar__start">
          <Input.Search
            allowClear
            className="um-search-input"
            aria-label="搜索用户名、邮箱或 ID"
            placeholder="搜索用户名、邮箱或 ID"
            autoCapitalize="none"
            spellCheck={false}
            value={searchInput}
            onChange={(e) => updateFilters({ q: e.target.value })}
            onSearch={(val) => updateFilters({ q: val })}
          />
          <Select<RoleFilter>
            className="um-filter-select"
            aria-label="按角色筛选"
            value={parsedFilters.role}
            onChange={(value) => updateFilters({ role: value })}
            options={[
              { label: '全部角色', value: 'all' },
              { label: '超级管理员', value: 'super_admin' },
              { label: '管理员', value: 'admin' },
              { label: '社区成员', value: 'user' },
              { label: '管理团队', value: 'admins' },
            ]}
          />
          <Select<StatusFilter>
            className="um-filter-select--status"
            aria-label="按状态筛选"
            value={parsedFilters.status}
            onChange={(value) => updateFilters({ status: value })}
            options={[
              { label: '全部状态', value: 'all' },
              { label: '正常', value: 'active' },
              { label: '已禁用', value: 'disabled' },
            ]}
          />
          <Select<ActionsPermissionFilter>
            className="um-filter-select--actions"
            aria-label="按 Actions 权限筛选"
            value={parsedFilters.actions}
            onChange={(value) => updateFilters({ actions: value })}
            options={[
              { label: '全部权限', value: 'all' },
              { label: '已授 Actions', value: 'granted' },
              { label: '未授 Actions', value: 'ungranted' },
            ]}
          />
        </div>

        <div className="ws-command-bar__end">
          {hasActiveFilters && (
            <Button onClick={resetFilters}>重置筛选</Button>
          )}
          <Tooltip title="刷新成员与授权数据">
            <Button
              icon={<ReloadOutlined spin={isRefreshing} />}
              onClick={handleRefresh}
              aria-label="刷新成员列表"
            >
              刷新
            </Button>
          </Tooltip>
          <span className="visually-hidden" role="status" aria-live="polite">
            当前共显示 {filteredUsers.length} 位成员
          </span>
        </div>
      </search>

      {/* 成员列表卡片 */}
      <section
        className="ws-section-card ws-section-card--flush um-table-card"
        aria-label="成员目录"
        aria-busy={isRefreshing}
      >
        {isRefreshing && users && <RefreshProgress label="正在刷新成员列表" />}

        {selectedUsers.length > 0 && (
          <div className="um-bulk-bar" role="region" aria-label="批量操作栏">
            <span className="um-bulk-bar__summary">
              <span>已选</span>
              <span className="um-bulk-bar__count">{selectedUsers.length}</span>
              <span>位成员</span>
            </span>
            <div className="um-bulk-bar__actions">
              <Button
                size="small"
                icon={<CheckCircleOutlined />}
                loading={bulkActionPending === 'enable'}
                disabled={bulkActionPending !== null && bulkActionPending !== 'enable'}
                onClick={() => void runBulkAction('enable')}
              >
                批量启用
              </Button>
              <Button
                size="small"
                danger
                icon={<PoweroffOutlined />}
                loading={bulkActionPending === 'disable'}
                disabled={bulkActionPending !== null && bulkActionPending !== 'disable'}
                onClick={() => void runBulkAction('disable')}
              >
                批量禁用
              </Button>
              <Dropdown
                menu={{ items: bulkRoleMenuItems }}
                trigger={['click']}
                disabled={bulkActionPending !== null}
              >
                <Button
                  size="small"
                  icon={<UserSwitchOutlined />}
                  loading={
                    bulkActionPending === 'set_role_admin' ||
                    bulkActionPending === 'set_role_user'
                  }
                >
                  批量调角色 <DownOutlined />
                </Button>
              </Dropdown>
              <Button
                size="small"
                icon={<ThunderboltOutlined />}
                loading={bulkActionPending === 'grant_actions'}
                disabled={bulkActionPending !== null && bulkActionPending !== 'grant_actions'}
                onClick={() => void runBulkAction('grant_actions')}
              >
                批量授 Actions
              </Button>
              <Button
                size="small"
                type="text"
                disabled={bulkActionPending !== null}
                onClick={() => setSelectedRowKeys([])}
              >
                取消选择
              </Button>
            </div>
          </div>
        )}

        <div className="ws-section-body">
          {isError ? (
            <div className="um-table-error">
              <Alert
                type="error"
                showIcon
                message="成员列表加载失败"
                description={responseErrorText(error) || '请检查网络连接或权限状态后重试。'}
                action={
                  <Button size="small" onClick={() => void refetchUsers()}>
                    重试
                  </Button>
                }
              />
            </div>
          ) : isLoading && !users ? (
            <LoadingState label="正在加载成员列表" />
          ) : (
            <div
              className="ws-table-scroll um-table-scroll"
              tabIndex={0}
              role="region"
              aria-label="成员目录表格"
            >
              <Table<User>
                columns={columns}
                dataSource={filteredUsers}
                rowKey="id"
                rowSelection={rowSelection}
                scroll={filteredUsers.length > 0 ? { x: 860 } : undefined}
                locale={{
                  emptyText: hasActiveFilters ? (
                    <div className="ws-empty-state">
                      <span>未找到匹配成员</span>
                      <Button onClick={resetFilters}>重置筛选</Button>
                    </div>
                  ) : (
                    <div className="ws-empty-state">
                      <span>暂无成员</span>
                      {isSuperAdmin && (
                        <Button
                          type="primary"
                          icon={<PlusOutlined />}
                          onClick={() => setIsCreateModalOpen(true)}
                        >
                          新建成员
                        </Button>
                      )}
                    </div>
                  ),
                }}
                pagination={{
                  defaultPageSize: 20,
                  showSizeChanger: true,
                  pageSizeOptions: ['10', '20', '50', '100'],
                  showTotal: (total) => `共 ${total} 位成员`,
                }}
              />
            </div>
          )}
        </div>
      </section>

      {/* 右侧成员详情与编辑抽屉 */}
      <UserInspectorDrawer
        open={inspectedUser !== null}
        user={inspectedUser}
        allUsers={allUsers}
        currentUser={currentUser}
        actionsPermission={inspectedUserActionsPerm}
        actionsPermissionLoading={permissionsQuery.isLoading}
        initialTab={inspectorInitialTab}
        onClose={() => setInspectorUserId(null)}
        onOpenResetPassword={(u) => setResetTarget({ id: u.id, username: u.username })}
        onRequestDelete={openDeleteConfirm}
      />

      {/* 新建成员弹窗 */}
      <CreateUserModal
        open={isCreateModalOpen}
        canAssignSuperAdmin={isSuperAdmin}
        onClose={() => setIsCreateModalOpen(false)}
      />

      {/* 重置密码弹窗 */}
      <ResetPasswordModal
        open={resetTarget !== null}
        userId={resetTarget?.id ?? null}
        username={resetTarget?.username ?? ''}
        onClose={() => setResetTarget(null)}
      />

      {/* 批量导入弹窗 */}
      <ImportUsersModal
        open={isImportModalOpen}
        onClose={() => setIsImportModalOpen(false)}
        onImported={() => {
          void refetchUsers()
        }}
      />

      {/* 永久删除二次输入用户名确认弹窗 */}
      <Modal
        title="永久删除成员账号"
        open={deleteTarget !== null}
        onCancel={closeDeleteConfirm}
        afterClose={() => setDeleteConfirmText('')}
        maskClosable={!deleteMutation.isPending}
        closable={!deleteMutation.isPending}
        keyboard={!deleteMutation.isPending}
        destroyOnHidden
        width={480}
        className="stripe-modal"
        footer={
          deleteTarget ? (
            <div className="um-delete-footer">
              {deleteTarget.is_active && deleteTargetGuards?.canToggleActive && (
                <Button
                  icon={<PoweroffOutlined />}
                  onClick={handleDisableInsteadOfDelete}
                  loading={updateMutation.isPending}
                  disabled={deleteMutation.isPending}
                >
                  改为禁用账号
                </Button>
              )}
              <div className="um-delete-footer__right">
                <Button
                  ref={cancelDeleteBtnRef}
                  autoFocus
                  onClick={closeDeleteConfirm}
                  disabled={deleteMutation.isPending}
                >
                  取消
                </Button>
                <Button
                  type="primary"
                  danger
                  disabled={deleteConfirmText !== deleteTarget.username}
                  loading={deleteMutation.isPending}
                  onClick={handleConfirmDelete}
                >
                  永久删除
                </Button>
              </div>
            </div>
          ) : null
        }
      >
        {deleteTarget && (
          <>
            <Alert
              type="error"
              showIcon
              className="um-modal-notice"
              message="此操作不可撤销"
              description="永久删除将移除该账号及其登录凭据。如仅需中止其访问权限，强烈建议先改为「禁用账号」。"
            />
            <div className="um-delete-target">
              <span
                className={`um-avatar um-avatar--${getRoleMeta(deleteTarget.role).tone}`}
                aria-hidden="true"
              >
                {getUserInitials(deleteTarget.username)}
              </span>
              <div className="um-member-copy">
                <div className="um-member-primary">
                  <span className="um-role-card__title">{deleteTarget.username}</span>
                  <span className={`um-pill um-pill--${getRoleMeta(deleteTarget.role).tone}`}>
                    {getRoleMeta(deleteTarget.role).label}
                  </span>
                </div>
                <span className="um-member-secondary">
                  {deleteTarget.email || '未绑定邮箱'} · #{deleteTarget.id}
                </span>
              </div>
            </div>
            <div>
              <label
                htmlFor="um-delete-confirm-input"
                className="stripe-form-label"
                style={{ marginBottom: 8 }}
              >
                请输入成员用户名 <strong>{deleteTarget.username}</strong> 以确认永久删除
              </label>
              <Input
                id="um-delete-confirm-input"
                value={deleteConfirmText}
                onChange={(e) => setDeleteConfirmText(e.target.value)}
                placeholder={deleteTarget.username}
                autoComplete="off"
                autoCapitalize="none"
                spellCheck={false}
                disabled={deleteMutation.isPending}
                onPressEnter={() => {
                  if (deleteConfirmText === deleteTarget.username) {
                    handleConfirmDelete()
                  }
                }}
              />
            </div>
          </>
        )}
      </Modal>
    </div>
  )
}

export default UserManagement
