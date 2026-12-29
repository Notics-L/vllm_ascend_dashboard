import type { User, UserRole } from '../services/users'

export const USERNAME_REGEX = /^[a-zA-Z0-9_-]+$/

export type RoleTone = 'danger' | 'warning' | 'info' | 'neutral'
export type RoleFilter = 'all' | 'super_admin' | 'admin' | 'user' | 'admins'
export type StatusFilter = 'all' | 'active' | 'disabled'
export type ActionsPermissionFilter = 'all' | 'granted' | 'ungranted'

export interface RoleMeta {
  value: UserRole | string
  label: string
  rank: number
  tone: RoleTone
}

export const ROLE_OPTIONS: readonly RoleMeta[] = [
  {
    value: 'super_admin',
    label: '超级管理员',
    rank: 3,
    tone: 'danger',
  },
  {
    value: 'admin',
    label: '管理员',
    rank: 2,
    tone: 'warning',
  },
  {
    value: 'user',
    label: '社区成员',
    rank: 1,
    tone: 'info',
  },
] as const

const ROLE_META_MAP: Record<string, RoleMeta> = Object.fromEntries(
  ROLE_OPTIONS.map((item) => [item.value, item]),
)

export function getRoleMeta(role: string): RoleMeta {
  return (
    ROLE_META_MAP[role] ?? {
      value: role,
      label: role || '未知角色',
      rank: 0,
      tone: 'neutral',
    }
  )
}

export function countActiveSuperAdmins(users: readonly Pick<User, 'role' | 'is_active'>[]): number {
  return users.reduce(
    (count, user) => (user.role === 'super_admin' && user.is_active ? count + 1 : count),
    0,
  )
}

export function isLastActiveSuperAdmin(
  target: Pick<User, 'id' | 'role' | 'is_active'>,
  allUsers: readonly Pick<User, 'id' | 'role' | 'is_active'>[],
  activeSuperAdminCount?: number,
): boolean {
  if (target.role !== 'super_admin' || !target.is_active) return false
  const count = activeSuperAdminCount ?? countActiveSuperAdmins(allUsers)
  return count <= 1
}

export interface UserActionGuards {
  isSelf: boolean
  isLastActiveSuperAdmin: boolean
  canEdit: boolean
  editDisabledReason: string | null
  canChangeRole: boolean
  roleDisabledReason: string | null
  canToggleActive: boolean
  toggleActiveDisabledReason: string | null
  canResetPassword: boolean
  resetPasswordDisabledReason: string | null
  canDelete: boolean
  deleteDisabledReason: string | null
  canBulkSelect: boolean
  bulkSelectDisabledReason: string | null
}

export function getUserActionGuards(
  target: Pick<User, 'id' | 'role' | 'is_active'>,
  currentUser: Pick<User, 'id' | 'role'> | null | undefined,
  allUsers: readonly Pick<User, 'id' | 'role' | 'is_active'>[],
  activeSuperAdminCount?: number,
): UserActionGuards {
  const isSelf = currentUser != null && currentUser.id === target.id
  const isActorSuperAdmin = currentUser?.role === 'super_admin'
  const lastSuper = isLastActiveSuperAdmin(target, allUsers, activeSuperAdminCount)

  const canEdit = isActorSuperAdmin
  const editDisabledReason = canEdit ? null : '仅超级管理员可编辑账号资料'

  let canChangeRole = true
  let roleDisabledReason: string | null = null
  if (!canEdit) {
    canChangeRole = false
    roleDisabledReason = '仅超级管理员可调整角色'
  } else if (isSelf) {
    canChangeRole = false
    roleDisabledReason = '为防止锁死管理权限，不可修改当前登录账号的角色'
  } else if (lastSuper) {
    canChangeRole = false
    roleDisabledReason = '系统至少需保留一位正常启用的超级管理员'
  }

  let canToggleActive = true
  let toggleActiveDisabledReason: string | null = null
  if (!canEdit) {
    canToggleActive = false
    toggleActiveDisabledReason = '仅超级管理员可更改账号状态'
  } else if (isSelf) {
    canToggleActive = false
    toggleActiveDisabledReason = '不可禁用当前正在登录的账号'
  } else if (lastSuper) {
    canToggleActive = false
    toggleActiveDisabledReason = '无法禁用系统最后一位正常启用的超级管理员'
  }

  let canResetPassword = true
  let resetPasswordDisabledReason: string | null = null
  if (isSelf) {
    canResetPassword = false
    resetPasswordDisabledReason = '请通过页面右上角用户菜单修改个人密码'
  } else if (!isActorSuperAdmin) {
    canResetPassword = false
    resetPasswordDisabledReason = '仅超级管理员可重置密码'
  }

  let canDelete = true
  let deleteDisabledReason: string | null = null
  if (!isActorSuperAdmin) {
    canDelete = false
    deleteDisabledReason = '仅超级管理员可删除成员账号'
  } else if (isSelf) {
    canDelete = false
    deleteDisabledReason = '不可删除当前正在登录的账号'
  } else if (lastSuper) {
    canDelete = false
    deleteDisabledReason = '无法删除系统最后一位正常启用的超级管理员'
  }

  let canBulkSelect = true
  let bulkSelectDisabledReason: string | null = null
  if (isSelf) {
    canBulkSelect = false
    bulkSelectDisabledReason = '不可批量操作当前登录账号'
  } else if (lastSuper) {
    canBulkSelect = false
    bulkSelectDisabledReason = '最后一位正常启用的超级管理员受保护，不可批量操作'
  } else if (!canEdit) {
    canBulkSelect = false
    bulkSelectDisabledReason = '仅超级管理员可批量操作账号'
  }

  return {
    isSelf,
    isLastActiveSuperAdmin: lastSuper,
    canEdit,
    editDisabledReason,
    canChangeRole,
    roleDisabledReason,
    canToggleActive,
    toggleActiveDisabledReason,
    canResetPassword,
    resetPasswordDisabledReason,
    canDelete,
    deleteDisabledReason,
    canBulkSelect,
    bulkSelectDisabledReason,
  }
}

export interface GuardCheckResult {
  allowed: boolean
  reason: string | null
}

export function canSaveUserChanges(
  target: Pick<User, 'id' | 'role' | 'is_active'>,
  draft: { role: string; is_active: boolean },
  currentUser: Pick<User, 'id' | 'role'> | null | undefined,
  allUsers: readonly Pick<User, 'id' | 'role' | 'is_active'>[],
  activeSuperAdminCount?: number,
): GuardCheckResult {
  const superAdminCount = activeSuperAdminCount ?? countActiveSuperAdmins(allUsers)
  const guards = getUserActionGuards(target, currentUser, allUsers, superAdminCount)
  if (!guards.canEdit) {
    return { allowed: false, reason: guards.editDisabledReason }
  }
  if (draft.role !== target.role && !guards.canChangeRole) {
    return { allowed: false, reason: guards.roleDisabledReason }
  }
  if (draft.role === 'super_admin' && target.role !== 'super_admin' && currentUser?.role !== 'super_admin') {
    return { allowed: false, reason: '仅超级管理员可授予超级管理员角色' }
  }
  if (draft.is_active !== target.is_active && !guards.canToggleActive) {
    return { allowed: false, reason: guards.toggleActiveDisabledReason }
  }
  if (
    target.role === 'super_admin' &&
    target.is_active &&
    (draft.role !== 'super_admin' || !draft.is_active) &&
    superAdminCount <= 1
  ) {
    return { allowed: false, reason: '系统至少需保留一位正常启用的超级管理员' }
  }
  return { allowed: true, reason: null }
}

export type BulkActionType = 'enable' | 'disable'

export function validateBulkAction(
  selectedUsers: readonly Pick<User, 'id' | 'role' | 'is_active'>[],
  allUsers: readonly Pick<User, 'id' | 'role' | 'is_active'>[],
  currentUser: Pick<User, 'id' | 'role'> | null | undefined,
  action: BulkActionType,
): GuardCheckResult {
  if (selectedUsers.length === 0) {
    return { allowed: false, reason: '请先选择至少一位成员' }
  }

  if (currentUser?.role !== 'super_admin') {
    return { allowed: false, reason: '仅超级管理员可批量调整账号状态' }
  }

  if (selectedUsers.some((u) => u.id === currentUser.id)) {
    return { allowed: false, reason: '批量操作不能包含当前登录账号' }
  }

  if (action === 'disable') {
    const selectedIds = new Set(selectedUsers.map((u) => u.id))
    const remainingActiveSuperAdmins = allUsers.filter(
      (u) => u.role === 'super_admin' && u.is_active && !selectedIds.has(u.id),
    ).length
    if (remainingActiveSuperAdmins < 1) {
      return {
        allowed: false,
        reason: '该批量操作将导致系统无可用超级管理员，请至少保留一位启用状态的超级管理员',
      }
    }
  }

  return { allowed: true, reason: null }
}

// ============ Strong Password Helpers ============

const UPPERCASE_CHARS = 'ABCDEFGHJKLMNPQRSTUVWXYZ'
const LOWERCASE_CHARS = 'abcdefghijkmnopqrstuvwxyz'
const DIGIT_CHARS = '23456789'
const SYMBOL_CHARS = '!@#$%^&*_-+='
const ALL_PASSWORD_CHARS = UPPERCASE_CHARS + LOWERCASE_CHARS + DIGIT_CHARS + SYMBOL_CHARS

function secureRandomIndex(maxExclusive: number): number {
  if (maxExclusive <= 1) return 0
  if (typeof globalThis.crypto !== 'undefined' && typeof globalThis.crypto.getRandomValues === 'function') {
    const limit = Math.floor(0x100000000 / maxExclusive) * maxExclusive
    const buf = new Uint32Array(1)
    let value = 0
    do {
      globalThis.crypto.getRandomValues(buf)
      value = buf[0]
    } while (value >= limit)
    return value % maxExclusive
  }
  return Math.floor(Math.random() * maxExclusive)
}

export function generateStrongPassword(length = 14): string {
  const targetLength = Math.max(8, Math.min(64, Math.floor(length)))
  const required = [
    UPPERCASE_CHARS[secureRandomIndex(UPPERCASE_CHARS.length)],
    LOWERCASE_CHARS[secureRandomIndex(LOWERCASE_CHARS.length)],
    DIGIT_CHARS[secureRandomIndex(DIGIT_CHARS.length)],
    SYMBOL_CHARS[secureRandomIndex(SYMBOL_CHARS.length)],
  ]
  const chars = [...required]
  while (chars.length < targetLength) {
    chars.push(ALL_PASSWORD_CHARS[secureRandomIndex(ALL_PASSWORD_CHARS.length)])
  }
  for (let i = chars.length - 1; i > 0; i -= 1) {
    const j = secureRandomIndex(i + 1)
    const tmp = chars[i]
    chars[i] = chars[j]
    chars[j] = tmp
  }
  return chars.join('')
}

export interface PasswordStrength {
  score: 0 | 1 | 2 | 3 | 4
  label: string
  tone: 'neutral' | 'danger' | 'warning' | 'info' | 'success'
  hint: string
}

export function evaluatePasswordStrength(password: string): PasswordStrength {
  if (!password) {
    return {
      score: 0,
      label: '未输入',
      tone: 'neutral',
      hint: '至少 6 位，建议 10 位以上并混合大小写、数字与符号',
    }
  }
  if (password.length < 6) {
    return {
      score: 1,
      label: '过短',
      tone: 'danger',
      hint: '密码长度至少需要 6 位',
    }
  }

  let classes = 0
  if (/[a-z]/.test(password)) classes += 1
  if (/[A-Z]/.test(password)) classes += 1
  if (/[0-9]/.test(password)) classes += 1
  if (/[^a-zA-Z0-9]/.test(password)) classes += 1

  if ((password.length >= 12 && classes >= 3) || (password.length >= 10 && classes === 4)) {
    return {
      score: 4,
      label: '强',
      tone: 'success',
      hint: '密码强度符合安全建议',
    }
  }
  if (password.length >= 8 && classes >= 2) {
    return {
      score: 3,
      label: '良好',
      tone: 'info',
      hint: '增加长度或特殊符号可进一步提升安全性',
    }
  }
  return {
    score: 2,
    label: '较弱',
    tone: 'warning',
    hint: '建议至少 10 位并同时包含大小写字母与数字',
  }
}

// ============ Filtering, Sorting, Stats & Query Params ============

export interface UserFilters {
  q: string
  role: RoleFilter
  status: StatusFilter
  actions: ActionsPermissionFilter
}

const VALID_ROLE_FILTERS = new Set<RoleFilter>(['all', 'super_admin', 'admin', 'user', 'admins'])
const VALID_STATUS_FILTERS = new Set<StatusFilter>(['all', 'active', 'disabled'])
const VALID_ACTIONS_FILTERS = new Set<ActionsPermissionFilter>(['all', 'granted', 'ungranted'])

export function parseUserFilterParams(searchParams: URLSearchParams): UserFilters {
  const rawQ = searchParams.get('q') ?? ''
  const rawRole = searchParams.get('role') ?? 'all'
  const rawStatus = searchParams.get('status') ?? 'all'
  const rawActions = searchParams.get('actions') ?? 'all'

  return {
    q: rawQ,
    role: VALID_ROLE_FILTERS.has(rawRole as RoleFilter) ? (rawRole as RoleFilter) : 'all',
    status: VALID_STATUS_FILTERS.has(rawStatus as StatusFilter)
      ? (rawStatus as StatusFilter)
      : 'all',
    actions: VALID_ACTIONS_FILTERS.has(rawActions as ActionsPermissionFilter)
      ? (rawActions as ActionsPermissionFilter)
      : 'all',
  }
}

export function buildUserFilterSearchParams(filters: UserFilters): URLSearchParams {
  const params = new URLSearchParams()
  const trimmedQ = filters.q.trim()
  if (trimmedQ) params.set('q', trimmedQ)
  if (filters.role !== 'all') params.set('role', filters.role)
  if (filters.status !== 'all') params.set('status', filters.status)
  if (filters.actions !== 'all') params.set('actions', filters.actions)
  return params
}

export interface UserStatsSummary {
  total: number
  active: number
  disabled: number
  superAdmins: number
  admins: number
  totalAdmins: number
  regularUsers: number
}

export function computeUserStats(users: readonly Pick<User, 'role' | 'is_active'>[]): UserStatsSummary {
  let active = 0
  let superAdmins = 0
  let admins = 0
  let regularUsers = 0

  for (const user of users) {
    if (user.is_active) active += 1
    if (user.role === 'super_admin') superAdmins += 1
    else if (user.role === 'admin') admins += 1
    else regularUsers += 1
  }

  return {
    total: users.length,
    active,
    disabled: users.length - active,
    superAdmins,
    admins,
    totalAdmins: superAdmins + admins,
    regularUsers,
  }
}

export function buildRoleFilterOptions(
  users: readonly Pick<User, 'role' | 'is_active'>[],
): Array<{ label: string; value: RoleFilter }> {
  if (users.length === 0) {
    return [
      { label: '全部角色', value: 'all' },
      { label: '超级管理员', value: 'super_admin' },
      { label: '管理员', value: 'admin' },
      { label: '社区成员', value: 'user' },
      { label: '管理团队（含超管）', value: 'admins' },
    ]
  }
  const stats = computeUserStats(users)
  return [
    { label: `全部角色 (${stats.total})`, value: 'all' },
    { label: `超级管理员 (${stats.superAdmins})`, value: 'super_admin' },
    { label: `管理员 (${stats.admins})`, value: 'admin' },
    { label: `社区成员 (${stats.regularUsers})`, value: 'user' },
    { label: `管理团队（含超管）(${stats.totalAdmins})`, value: 'admins' },
  ]
}

export function clampTablePage(page: number, total: number, pageSize: number): number {
  const safePageSize = Math.max(1, Math.floor(pageSize))
  const maxPage = Math.max(1, Math.ceil(Math.max(0, total) / safePageSize))
  return Math.min(Math.max(1, Math.floor(page)), maxPage)
}

export function filterUsers<T extends User>(
  users: readonly T[],
  filters: UserFilters,
  actionsGrantedUsernames: ReadonlySet<string>,
): T[] {
  const keyword = filters.q.trim().toLowerCase()
  const idKeyword = keyword.startsWith('#') ? keyword.slice(1) : keyword

  return users.filter((user) => {
    if (keyword) {
      const matchUsername = user.username.toLowerCase().includes(keyword)
      const matchEmail = (user.email ?? '').toLowerCase().includes(keyword)
      const matchPhone = (user.phone ?? '').toLowerCase().includes(keyword)
      const matchId = idKeyword !== '' && String(user.id) === idKeyword
      if (!matchUsername && !matchEmail && !matchPhone && !matchId) {
        return false
      }
    }

    if (filters.role === 'admins') {
      if (user.role !== 'admin' && user.role !== 'super_admin') return false
    } else if (filters.role !== 'all' && user.role !== filters.role) {
      return false
    }

    if (filters.status === 'active' && !user.is_active) return false
    if (filters.status === 'disabled' && user.is_active) return false

    if (filters.actions !== 'all') {
      const hasActions = actionsGrantedUsernames.has(user.username.toLowerCase())
      if (filters.actions === 'granted' && !hasActions) return false
      if (filters.actions === 'ungranted' && hasActions) return false
    }

    return true
  })
}

const usernameCollator = new Intl.Collator('zh-CN', { numeric: true, sensitivity: 'base' })

export function compareUsersByUsername(a: Pick<User, 'username'>, b: Pick<User, 'username'>): number {
  return usernameCollator.compare(a.username, b.username)
}

export function compareUsersByRole(
  a: Pick<User, 'role' | 'username'>,
  b: Pick<User, 'role' | 'username'>,
): number {
  const rankDiff = getRoleMeta(a.role).rank - getRoleMeta(b.role).rank
  if (rankDiff !== 0) return rankDiff
  return compareUsersByUsername(a, b)
}

export function compareUsersByStatus(
  a: Pick<User, 'is_active' | 'username'>,
  b: Pick<User, 'is_active' | 'username'>,
): number {
  const diff = Number(a.is_active) - Number(b.is_active)
  if (diff !== 0) return diff
  return compareUsersByUsername(a, b)
}

export function compareUsersByCreatedAt(
  a: Pick<User, 'created_at' | 'id'>,
  b: Pick<User, 'created_at' | 'id'>,
): number {
  const timeA = Date.parse(a.created_at)
  const timeB = Date.parse(b.created_at)
  const safeA = Number.isNaN(timeA) ? 0 : timeA
  const safeB = Number.isNaN(timeB) ? 0 : timeB
  if (safeA !== safeB) return safeA - safeB
  return a.id - b.id
}

export function getUserInitials(username: string): string {
  const cleaned = username.trim()
  if (!cleaned) return '?'
  const parts = cleaned.split(/[\s._-]+/).filter(Boolean)
  if (parts.length >= 2) {
    return `${parts[0][0]}${parts[1][0]}`.toUpperCase()
  }
  return cleaned.slice(0, 2).toUpperCase()
}

export function normalizeOptionalField(value: string | null | undefined): string | null {
  if (typeof value !== 'string') return null
  const trimmed = value.trim()
  return trimmed.length > 0 ? trimmed : null
}
