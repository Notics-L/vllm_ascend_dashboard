import { useCallback, useEffect, useMemo, useRef, useState } from 'react'
import type { Key } from 'react'
import { Link, useSearchParams } from 'react-router-dom'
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
  EditOutlined,
  LockOutlined,
  MoreOutlined,
  PlusOutlined,
  PoweroffOutlined,
  ReloadOutlined,
  SafetyOutlined,
  ThunderboltOutlined,
  UploadOutlined,
} from '@ant-design/icons'
import { useUsers, useDeleteUser } from '../hooks/useUsers'
import { useCurrentUser } from '../hooks/useCurrentUser'
import { batchUserStatus, terminateSessions } from '../services/users'
import type { User } from '../services/users'
import {
  getAdminPermissions,
  type WorkflowActionPermission,
} from '../services/workflowActions'
import { responseErrorText } from '../utils/requestError'
import { formatTimezone, fromTimezoneNow } from '../utils/timezone'
import { LoadingState, RefreshProgress } from '../components/LoadingFeedback'
import ResetPasswordModal from '../components/ResetPasswordModal'
import ImportUsersModal from '../components/ImportUsersModal'
import CreateUserModal from '../components/CreateUserModal'
import UserInspectorDrawer from '../components/UserInspectorDrawer'
import UserAvatar from '../components/UserAvatar'
import {
  buildRoleFilterOptions,
  buildUserFilterSearchParams,
  clampTablePage,
  compareUsersByCreatedAt,
  compareUsersByRole,
  compareUsersByStatus,
  compareUsersByUsername,
  countActiveSuperAdmins,
  filterUsers,
  getRoleMeta,
  getUserActionGuards,
  parseUserFilterParams,
  validateBulkAction,
  type ActionsPermissionFilter,
  type BulkActionType,
  type RoleFilter,
  type StatusFilter,
  type UserActionGuards,
  type UserFilters,
} from './userManagementUtils'
import '../components/Modal.css'
import './UserManagement.css'

const SEARCH_DEBOUNCE_MS = 250
const DEFAULT_PAGE_SIZE = 20
const PAGE_SIZE_OPTIONS = ['10', '20', '50', '100']
const TABLE_SCROLL = { x: 860 }
const STATUS_FILTER_OPTIONS: Array<{ label: string; value: StatusFilter }> = [
  { label: '全部状态', value: 'all' },
  { label: '正常', value: 'active' },
  { label: '已禁用', value: 'disabled' },
]
const ACTIONS_FILTER_OPTIONS: Array<{ label: string; value: ActionsPermissionFilter }> = [
  { label: '全部权限', value: 'all' },
  { label: '已授 Actions', value: 'granted' },
  { label: '未授 Actions', value: 'ungranted' },
]

function UserManagement() {
  const { message, modal } = App.useApp()
  const queryClient = useQueryClient()
  const [searchParams, setSearchParams] = useSearchParams()

  const parsedFilters = useMemo(() => parseUserFilterParams(searchParams), [searchParams])
  const [searchInput, setSearchInput] = useState(parsedFilters.q)
  const [currentPage, setCurrentPage] = useState(1)
  const [pageSize, setPageSize] = useState(DEFAULT_PAGE_SIZE)
  const searchDebounceRef = useRef<number | null>(null)
  const lastCommittedQRef = useRef(parsedFilters.q)
  const parsedFiltersRef = useRef(parsedFilters)
  parsedFiltersRef.current = parsedFilters
  const searchParamsRef = useRef(searchParams)
  searchParamsRef.current = searchParams
  const searchInputRef = useRef(searchInput)
  searchInputRef.current = searchInput

  // Keep search input synchronized on external deep-links or browser back/forward navigation.
  useEffect(() => {
    const urlQ = parsedFilters.q
    if (urlQ === lastCommittedQRef.current) {
      return
    }
    lastCommittedQRef.current = urlQ
    if (searchDebounceRef.current !== null) {
      window.clearTimeout(searchDebounceRef.current)
      searchDebounceRef.current = null
    }
    setSearchInput(urlQ)
  }, [parsedFilters.q])

  useEffect(() => {
    return () => {
      if (searchDebounceRef.current !== null) {
        window.clearTimeout(searchDebounceRef.current)
        searchDebounceRef.current = null
      }
    }
  }, [])

  const commitFiltersToUrl = useCallback(
    (next: UserFilters) => {
      if (searchDebounceRef.current !== null) {
        window.clearTimeout(searchDebounceRef.current)
        searchDebounceRef.current = null
      }
      const nextParams = buildUserFilterSearchParams(next)
      lastCommittedQRef.current = next.q.trim()
      if (nextParams.toString() === searchParamsRef.current.toString()) {
        return
      }
      setSearchParams(nextParams, { replace: true })
    },
    [setSearchParams],
  )

  const handleSearchInputChange = useCallback(
    (value: string) => {
      setSearchInput(value)
      setCurrentPage(1)
      if (searchDebounceRef.current !== null) {
        window.clearTimeout(searchDebounceRef.current)
        searchDebounceRef.current = null
      }
      if (value === '') {
        commitFiltersToUrl({ ...parsedFiltersRef.current, q: '' })
        return
      }
      searchDebounceRef.current = window.setTimeout(() => {
        searchDebounceRef.current = null
        commitFiltersToUrl({ ...parsedFiltersRef.current, q: value })
      }, SEARCH_DEBOUNCE_MS)
    },
    [commitFiltersToUrl],
  )

  const handleSearchSubmit = useCallback(
    (value: string) => {
      setSearchInput(value)
      setCurrentPage(1)
      commitFiltersToUrl({ ...parsedFiltersRef.current, q: value })
    },
    [commitFiltersToUrl],
  )

  const updateFilters = useCallback(
    (patch: Partial<UserFilters>) => {
      const next: UserFilters = {
        q: patch.q !== undefined ? patch.q : searchInputRef.current,
        role: patch.role !== undefined ? patch.role : parsedFiltersRef.current.role,
        status: patch.status !== undefined ? patch.status : parsedFiltersRef.current.status,
        actions: patch.actions !== undefined ? patch.actions : parsedFiltersRef.current.actions,
      }
      if (patch.q !== undefined) {
        setSearchInput(patch.q)
      }
      setCurrentPage(1)
      commitFiltersToUrl(next)
    },
    [commitFiltersToUrl],
  )

  const resetFilters = useCallback(() => {
    setSearchInput('')
    setCurrentPage(1)
    commitFiltersToUrl({ q: '', role: 'all', status: 'all', actions: 'all' })
  }, [commitFiltersToUrl])

  // Modals & Inspector Drawer state
  const [isCreateModalOpen, setIsCreateModalOpen] = useState(false)
  const [isImportModalOpen, setIsImportModalOpen] = useState(false)
  const [inspectorUserId, setInspectorUserId] = useState<number | null>(null)

  const [resetTarget, setResetTarget] = useState<{ id: number; username: string } | null>(null)
  const [deleteTarget, setDeleteTarget] = useState<User | null>(null)
  const [deleteConfirmText, setDeleteConfirmText] = useState('')
  const cancelDeleteBtnRef = useRef<HTMLButtonElement>(null)

  // Selection & per-row pending tracking
  const [selectedRowKeys, setSelectedRowKeys] = useState<Key[]>([])
  const [pendingRowId, setPendingRowId] = useState<number | null>(null)
  const [bulkActionPending, setBulkActionPending] = useState<BulkActionType | null>(null)
  const [statusChange, setStatusChange] = useState<{ users: User[]; active: boolean } | null>(null)
  const [statusReason, setStatusReason] = useState('')
  const { data: currentUser } = useCurrentUser()
  const isSuperAdmin = currentUser?.role === 'super_admin'

  const {
    data: users,
    isLoading,
    isFetching,
    isError,
    error,
    refetch: refetchUsers,
  } = useUsers({ enabled: isSuperAdmin })
  const { mutate: mutateDeleteUser, isPending: isDeletePending } = useDeleteUser()


  const permissionsQuery = useQuery({
    queryKey: ['workflow-action-admin-permissions'],
    queryFn: getAdminPermissions,
    enabled: isSuperAdmin,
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

  // Also reset to page 1 on URL Back/Forward or external query param changes.
  useEffect(() => {
    setCurrentPage(1)
  }, [activeFilters.q, activeFilters.role, activeFilters.status, activeFilters.actions])

  const roleFilterOptions = useMemo(
    () => buildRoleFilterOptions(allUsers),
    [allUsers],
  )

  const safeCurrentPage = clampTablePage(currentPage, filteredUsers.length, pageSize)

  const tablePagination = useMemo<TableProps<User>['pagination']>(
    () => ({
      current: safeCurrentPage,
      pageSize,
      showSizeChanger: true,
      pageSizeOptions: PAGE_SIZE_OPTIONS,
      showTotal: (total) => `共 ${total} 位成员`,
      onChange: (page, nextPageSize) => {
        if (nextPageSize !== pageSize) {
          setPageSize(nextPageSize)
          setCurrentPage(1)
        } else {
          setCurrentPage(page)
        }
      },
    }),
    [pageSize, safeCurrentPage],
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

  const activeSuperAdminCount = useMemo(
    () => countActiveSuperAdmins(allUsers),
    [allUsers],
  )

  const userGuardsMap = useMemo(() => {
    const map = new Map<number, UserActionGuards>()
    for (const user of allUsers) {
      map.set(user.id, getUserActionGuards(user, currentUser, allUsers, activeSuperAdminCount))
    }
    return map
  }, [allUsers, currentUser, activeSuperAdminCount])

  const deleteTargetGuards = useMemo(
    () =>
      deleteTarget
        ? (userGuardsMap.get(deleteTarget.id) ??
          getUserActionGuards(deleteTarget, currentUser, allUsers, activeSuperAdminCount))
        : null,
    [deleteTarget, userGuardsMap, currentUser, allUsers, activeSuperAdminCount],
  )

  const openInspector = useCallback((user: User) => {
    setInspectorUserId(user.id)
  }, [])

  const handleCloseInspector = useCallback(() => {
    setInspectorUserId(null)
  }, [])

  const handleOpenCreateModal = useCallback(() => {
    setIsCreateModalOpen(true)
  }, [])

  const handleCloseCreateModal = useCallback(() => {
    setIsCreateModalOpen(false)
  }, [])

  const handleCloseImportModal = useCallback(() => {
    setIsImportModalOpen(false)
  }, [])

  const handleOpenResetPassword = useCallback((user: Pick<User, 'id' | 'username'>) => {
    setResetTarget({ id: user.id, username: user.username })
  }, [])

  const handleCloseResetModal = useCallback(() => {
    setResetTarget(null)
  }, [])

  const handleUsersImported = useCallback(() => {
    void refetchUsers()
  }, [refetchUsers])

  const handleRefresh = () => {
    void refetchUsers()
    if (isSuperAdmin) {
      void permissionsQuery.refetch()
    }
  }

  const handleToggleRowActive = useCallback((user: User) => {
    if (!userGuardsMap.get(user.id)?.canToggleActive) return
    setStatusReason('')
    setStatusChange({ users: [user], active: !user.is_active })
  }, [userGuardsMap])

  const openDeleteConfirm = useCallback(
    (user: User) => {
      const guards =
        userGuardsMap.get(user.id) ??
        getUserActionGuards(user, currentUser, allUsers, activeSuperAdminCount)
      if (!guards.canDelete) {
        message.warning(guards.deleteDisabledReason || '当前账号受保护，不可删除')
        return
      }
      setDeleteConfirmText('')
      setDeleteTarget(user)
    },
    [activeSuperAdminCount, allUsers, currentUser, message, userGuardsMap],
  )

  const closeDeleteConfirm = () => {
    if (isDeletePending) return
    setDeleteTarget(null)
    setDeleteConfirmText('')
  }

  const handleDisableInsteadOfDelete = () => {
    if (!deleteTarget) return
    handleToggleRowActive(deleteTarget)
    closeDeleteConfirm()
  }

  const handleConfirmDelete = () => {
    if (!deleteTarget || deleteConfirmText !== deleteTarget.username) return
    const target = deleteTarget
    setPendingRowId(target.id)
    mutateDeleteUser(target.id, {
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

  const runBulkAction = (action: BulkActionType) => {
    const guard = validateBulkAction(selectedUsers, allUsers, currentUser, action)
    if (!guard.allowed) {
      message.error(guard.reason || '当前批量操作受限')
      return
    }
    const active = action === 'enable'
    const targets = selectedUsers.filter((user) => user.is_active !== active)
    if (!targets.length) {
      message.info('所选成员已处于目标状态')
      return
    }
    setStatusReason('')
    setStatusChange({ users: targets, active })
  }

  const confirmStatus = async () => {
    if (!statusChange || !statusReason.trim() || bulkActionPending) return
    const { users: targets, active } = statusChange
    setBulkActionPending(active ? 'enable' : 'disable')
    const ids = targets.map(target => target.id)
    try {
      await batchUserStatus(ids, active, statusReason)
      setSelectedRowKeys(prev => prev.filter(key => !ids.includes(Number(key))))
      setStatusChange(null)
      message.success(`已${active ? '启用' : '禁用'} ${ids.length} 位成员`)
      void queryClient.invalidateQueries({ queryKey: ['users'] })
      void queryClient.invalidateQueries({ queryKey: ['iam'] })
    } catch (error) {
      message.error(responseErrorText(error) || '更新失败，请刷新后重试')
    } finally {
      setBulkActionPending(null)
    }
  }

  const columns = useMemo<TableProps<User>['columns']>(
    () => [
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
              <UserAvatar
                size={32}
                className={`um-avatar um-avatar--${meta.tone}`}
                username={record.username}
                avatarUrl={record.avatar_url || record.github_avatar_url}
              />
              <div className="um-member-copy">
                <div className="um-member-primary">
                  <button
                    type="button"
                    className="um-user-link"
                    onClick={() => openInspector(record)}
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
              <Link to={`/admin/users/permissions?member=${record.id}`}
                className="um-perm-trigger"
                aria-label={`管理 ${record.username} 的 Actions 授权`}
              >
                <ThunderboltOutlined aria-hidden="true" />
                Actions
              </Link>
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
          const guards =
            userGuardsMap.get(record.id) ??
            getUserActionGuards(record, currentUser, allUsers, activeSuperAdminCount)
          const rowBusy = pendingRowId === record.id

          const menuItems: MenuProps['items'] = [
            {
              key: 'edit',
              icon: <EditOutlined />,
              label: '编辑资料',
              disabled: !guards.canEdit,
              title: guards.editDisabledReason ?? undefined,
              onClick: () => openInspector(record),
            },
            {
              key: 'permissions',
              icon: <SafetyOutlined />,
              label: <Link to={`/admin/users/permissions?member=${record.id}`}>角色与专项授权</Link>,
            },
            {
              key: 'reset-password',
              icon: <LockOutlined />,
              label: '重置密码',
              disabled: !guards.canResetPassword,
              title: guards.resetPasswordDisabledReason ?? undefined,
              onClick: () => handleOpenResetPassword(record),
            },
            {
              key: 'terminate-sessions',
              icon: <PoweroffOutlined />,
              label: '强制退出所有设备',
              disabled: record.id === currentUser?.id,
              onClick: () => modal.confirm({
                title: `让 ${record.username} 在所有设备上退出？`,
                content: '现有会话和刷新令牌将立即失效，账号仍可重新登录。',
                okText: '确认退出',
                onOk: async () => {
                  try {
                    await terminateSessions(record.id)
                    message.success('已注销全部会话')
                  } catch (err) {
                    message.error(responseErrorText(err) || '注销会话失败')
                    throw err
                  }
                },
              }),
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
                onClick={() => openInspector(record)}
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
    ],
    [
      actionsPermMap,
      activeSuperAdminCount,
      allUsers,
      currentUser,
      handleOpenResetPassword,
      handleToggleRowActive,
      modal,
      message,
      openDeleteConfirm,
      openInspector,
      pendingRowId,
      userGuardsMap,
    ],
  )

  const rowSelection = useMemo<TableProps<User>['rowSelection']>(
    () => ({
      selectedRowKeys,
      preserveSelectedRowKeys: false,
      onChange: (keys) => setSelectedRowKeys(keys),
      getCheckboxProps: (record) => {
        const guards =
          userGuardsMap.get(record.id) ??
          getUserActionGuards(record, currentUser, allUsers, activeSuperAdminCount)
        return {
          disabled: !guards.canBulkSelect,
          'aria-label': `选择成员 ${record.username}`,
        }
      },
      renderCell: (_checked, record, _index, originNode) => {
        const guards =
          userGuardsMap.get(record.id) ??
          getUserActionGuards(record, currentUser, allUsers, activeSuperAdminCount)
        if (!guards.canBulkSelect && guards.bulkSelectDisabledReason) {
          return (
            <Tooltip title={guards.bulkSelectDisabledReason}>
              <span>{originNode}</span>
            </Tooltip>
          )
        }
        return originNode
      },
    }),
    [activeSuperAdminCount, allUsers, currentUser, selectedRowKeys, userGuardsMap],
  )

  const tableLocale = useMemo<TableProps<User>['locale']>(
    () => ({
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
              onClick={handleOpenCreateModal}
            >
              新建成员
            </Button>
          )}
        </div>
      ),
    }),
    [handleOpenCreateModal, hasActiveFilters, isSuperAdmin, resetFilters],
  )

  const isRefreshing = isFetching || permissionsQuery.isFetching
  if (!isSuperAdmin) return null

  return (
    <div className="stripe-page-container ws-container-scope ws-stack um-page ws-viewport-page">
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
            onChange={(e) => handleSearchInputChange(e.target.value)}
            onSearch={handleSearchSubmit}
          />
          <Select<RoleFilter>
            className="um-filter-select"
            aria-label="按角色筛选"
            value={parsedFilters.role}
            onChange={(value) => updateFilters({ role: value })}
            options={roleFilterOptions}
            popupMatchSelectWidth={false}
          />
          <Select<StatusFilter>
            className="um-filter-select--status"
            aria-label="按状态筛选"
            value={parsedFilters.status}
            onChange={(value) => updateFilters({ status: value })}
            options={STATUS_FILTER_OPTIONS}
          />
          <Select<ActionsPermissionFilter>
            className="um-filter-select--actions"
            aria-label="按 Actions 权限筛选"
            value={parsedFilters.actions}
            onChange={(value) => updateFilters({ actions: value })}
            options={ACTIONS_FILTER_OPTIONS}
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
          <span className="ws-command-bar__divider" aria-hidden="true" />
          <Link className="stripe-action-link" to="/admin/users/permissions">
            <SafetyOutlined /> 权限中心
          </Link>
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
            onClick={handleOpenCreateModal}
            disabled={!isSuperAdmin}
          >
            新建成员
          </Button>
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
                scroll={filteredUsers.length > 0 ? TABLE_SCROLL : undefined}
                locale={tableLocale}
                pagination={tablePagination}
              />
            </div>
          )}
        </div>
      </section>

      {/* 右侧成员详情与编辑抽屉 */}
      {inspectedUser !== null && (
        <UserInspectorDrawer
          open
          user={inspectedUser}
          allUsers={allUsers}
          currentUser={currentUser}
          onRequestStatus={handleToggleRowActive}
          onClose={handleCloseInspector}
          onOpenResetPassword={handleOpenResetPassword}
          onRequestDelete={openDeleteConfirm}
        />
      )}

      {/* 新建成员弹窗 */}
      {isCreateModalOpen && (
        <CreateUserModal
          open
          onClose={handleCloseCreateModal}
        />
      )}

      {/* 重置密码弹窗 */}
      {resetTarget !== null && (
        <ResetPasswordModal
          open
          userId={resetTarget.id}
          username={resetTarget.username}
          onClose={handleCloseResetModal}
        />
      )}

      {/* 批量导入弹窗 */}
      {isImportModalOpen && (
        <ImportUsersModal
          open
          onClose={handleCloseImportModal}
          onImported={handleUsersImported}
        />
      )}

      {statusChange && (
        <Modal
          open
          title={`${statusChange.active ? '启用' : '禁用'} ${statusChange.users.length} 位成员`}
          okText={statusChange.active ? '确认启用' : '确认禁用'}
          okButtonProps={{ danger: !statusChange.active, disabled: !statusReason.trim() }}
          confirmLoading={!!bulkActionPending}
          cancelButtonProps={{ disabled: !!bulkActionPending }}
          onCancel={() => !bulkActionPending && setStatusChange(null)}
          onOk={confirmStatus}
        >
          <p style={{ maxHeight: 120, overflow: 'auto', overflowWrap: 'anywhere' }}>
            {statusChange.users.map((user) => user.username).join('、')}
          </p>
          {!statusChange.active && <p>禁用后账号将不能登录，历史数据保留。</p>}
          <label htmlFor="status-reason">变更原因（必填，将写入审计记录）</label>
          <Input.TextArea
            id="status-reason"
            maxLength={500}
            disabled={!!bulkActionPending}
            value={statusReason}
            onChange={(e) => setStatusReason(e.target.value)}
          />
        </Modal>
      )}

      {/* 永久删除二次输入用户名确认弹窗 */}
      {deleteTarget !== null && (
        <Modal
          title="永久删除成员账号"
          open
          onCancel={closeDeleteConfirm}
          afterClose={() => setDeleteConfirmText('')}
          maskClosable={!isDeletePending}
          closable={!isDeletePending}
          keyboard={!isDeletePending}
          destroyOnHidden
          width={480}
          className="stripe-modal"
          footer={
            <div className="um-delete-footer">
              {deleteTarget.is_active && deleteTargetGuards?.canToggleActive && (
                <Button
                  icon={<PoweroffOutlined />}
                  onClick={handleDisableInsteadOfDelete}
                  loading={bulkActionPending !== null}
                  disabled={isDeletePending}
                >
                  改为禁用账号
                </Button>
              )}
              <div className="um-delete-footer__right">
                <Button
                  ref={cancelDeleteBtnRef}
                  autoFocus
                  onClick={closeDeleteConfirm}
                  disabled={isDeletePending}
                >
                  取消
                </Button>
                <Button
                  type="primary"
                  danger
                  disabled={deleteConfirmText !== deleteTarget.username}
                  loading={isDeletePending}
                  onClick={handleConfirmDelete}
                >
                  永久删除
                </Button>
              </div>
            </div>
          }
        >
          <Alert
            type="error"
            showIcon
            className="um-modal-notice"
            message="此操作不可撤销"
            description="永久删除将移除该账号及其登录凭据。如仅需中止其访问权限，强烈建议先改为「禁用账号」。"
          />
          <div className="um-delete-target">
            <UserAvatar
              size={32}
              className={`um-avatar um-avatar--${getRoleMeta(deleteTarget.role).tone}`}
              username={deleteTarget.username}
              avatarUrl={deleteTarget.avatar_url || deleteTarget.github_avatar_url}
            />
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
              disabled={isDeletePending}
              onPressEnter={() => {
                if (deleteConfirmText === deleteTarget.username) {
                  handleConfirmDelete()
                }
              }}
            />
          </div>
        </Modal>
      )}
    </div>
  )
}

export default UserManagement
