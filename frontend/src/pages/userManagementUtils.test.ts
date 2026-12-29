import { describe, expect, it } from 'vitest'
import type { User } from '../services/users'
import {
  buildRoleFilterOptions,
  buildUserFilterSearchParams,
  canSaveUserChanges,
  clampTablePage,
  compareUsersByCreatedAt,
  compareUsersByRole,
  compareUsersByStatus,
  compareUsersByUsername,
  computeUserStats,
  countActiveSuperAdmins,
  evaluatePasswordStrength,
  filterUsers,
  generateStrongPassword,
  getRoleMeta,
  getUserActionGuards,
  getUserInitials,
  isLastActiveSuperAdmin,
  normalizeOptionalField,
  parseUserFilterParams,
  USERNAME_REGEX,
  validateBulkAction,
} from './userManagementUtils'

const makeUser = (overrides: Partial<User> & { id: number; username: string }): User => ({
  email: `${overrides.username}@example.com`,
  phone: null,
  role: 'user',
  is_active: true,
  created_at: '2026-01-10T08:00:00Z',
  ...overrides,
})

describe('userManagementUtils - role metadata', () => {
  it('maps roles to unified labels and sort order', () => {
    expect(getRoleMeta('super_admin').label).toBe('超级管理员')
    expect(getRoleMeta('admin').label).toBe('管理员')
    expect(getRoleMeta('user').label).toBe('社区成员')
    expect(getRoleMeta('super_admin').rank).toBeGreaterThan(getRoleMeta('admin').rank)
    expect(getRoleMeta('admin').rank).toBeGreaterThan(getRoleMeta('user').rank)
  })

  it('does not treat ordinary administrators as account owners', () => {
    const actor = makeUser({ id: 5, username: 'manager', role: 'admin' })
    const target = makeUser({ id: 6, username: 'member', role: 'user' })
    expect(getUserActionGuards(target, actor, [actor, target])).toMatchObject({
      canEdit: false, canResetPassword: false, canToggleActive: false, canChangeRole: false, canDelete: false,
    })
  })
})

describe('userManagementUtils - self-lockout & last-super-admin guards', () => {
  const soloSuper = makeUser({ id: 1, username: 'root_admin', role: 'super_admin', is_active: true })
  const secondSuper = makeUser({ id: 2, username: 'backup_admin', role: 'super_admin', is_active: true })
  const disabledSuper = makeUser({ id: 3, username: 'old_admin', role: 'super_admin', is_active: false })
  const manager = makeUser({ id: 4, username: 'ops_manager', role: 'admin', is_active: true })
  const member = makeUser({ id: 5, username: 'dev_member', role: 'user', is_active: true })

  it('blocks self-demotion, self-disable, self-delete, self-password-reset, and self-bulk-select', () => {
    const users = [soloSuper, secondSuper, manager, member]
    const guards = getUserActionGuards(soloSuper, soloSuper, users)

    expect(guards.isSelf).toBe(true)
    expect(guards.canEdit).toBe(true)
    expect(guards.canChangeRole).toBe(false)
    expect(guards.canToggleActive).toBe(false)
    expect(guards.canResetPassword).toBe(false)
    expect(guards.canDelete).toBe(false)
    expect(guards.canBulkSelect).toBe(false)

    expect(
      canSaveUserChanges(soloSuper, { role: 'admin', is_active: true }, soloSuper, users).allowed,
    ).toBe(false)
    expect(
      canSaveUserChanges(soloSuper, { role: 'super_admin', is_active: false }, soloSuper, users).allowed,
    ).toBe(false)
    expect(
      canSaveUserChanges(soloSuper, { role: 'super_admin', is_active: true }, soloSuper, users).allowed,
    ).toBe(true)
  })

  it('protects the last active super_admin even when disabled super_admins exist', () => {
    const users = [soloSuper, disabledSuper, manager, member]
    expect(countActiveSuperAdmins(users)).toBe(1)
    expect(isLastActiveSuperAdmin(soloSuper, users)).toBe(true)
    expect(isLastActiveSuperAdmin(disabledSuper, users)).toBe(false)

    // Another super_admin actor cannot disable/demote/delete the solo active super_admin
    const guards = getUserActionGuards(soloSuper, disabledSuper, users)
    expect(guards.isLastActiveSuperAdmin).toBe(true)
    expect(guards.canChangeRole).toBe(false)
    expect(guards.canToggleActive).toBe(false)
    expect(guards.canDelete).toBe(false)
    expect(guards.canBulkSelect).toBe(false)

    // Disabled super_admin can still be re-enabled or deleted by an active super_admin
    const disabledGuards = getUserActionGuards(disabledSuper, soloSuper, users)
    expect(disabledGuards.canToggleActive).toBe(true)
    expect(disabledGuards.canDelete).toBe(true)
    expect(disabledGuards.canResetPassword).toBe(true)
  })

  it('allows super_admin to manage another active super_admin when at least two exist', () => {
    const users = [soloSuper, secondSuper, member]
    const guards = getUserActionGuards(secondSuper, soloSuper, users)

    expect(guards.isSelf).toBe(false)
    expect(guards.isLastActiveSuperAdmin).toBe(false)
    expect(guards.canEdit).toBe(true)
    expect(guards.canChangeRole).toBe(true)
    expect(guards.canToggleActive).toBe(true)
    expect(guards.canResetPassword).toBe(true)
    expect(guards.canDelete).toBe(true)
    expect(guards.canBulkSelect).toBe(true)
  })

  it('blocks bulk actions that would disable or demote all remaining active super_admins', () => {
    const users = [soloSuper, secondSuper, member]
    // Bulk disabling soloSuper + secondSuper leaves 0 active super_admins
    expect(validateBulkAction([secondSuper], [secondSuper, member], soloSuper, 'disable').allowed).toBe(false)
    // Bulk disabling secondSuper while soloSuper stays active is allowed
    expect(validateBulkAction([secondSuper], users, soloSuper, 'disable').allowed).toBe(true)
    // Bulk action including self is always blocked
    expect(validateBulkAction([soloSuper, member], users, soloSuper, 'enable').allowed).toBe(false)
    expect(validateBulkAction([member], users, manager, 'disable').allowed).toBe(false)
    expect(validateBulkAction([member], users, undefined, 'enable').allowed).toBe(false)
  })
})

describe('userManagementUtils - strong password generator & evaluator', () => {
  it('generates strong passwords containing all 4 character classes', () => {
    for (let i = 0; i < 15; i += 1) {
      const pwd = generateStrongPassword(14)
      expect(pwd).toHaveLength(14)
      expect(/[A-Z]/.test(pwd)).toBe(true)
      expect(/[a-z]/.test(pwd)).toBe(true)
      expect(/[0-9]/.test(pwd)).toBe(true)
      expect(/[^a-zA-Z0-9]/.test(pwd)).toBe(true)
      expect(evaluatePasswordStrength(pwd).score).toBe(4)
    }
    expect(generateStrongPassword(4)).toHaveLength(8)
  })

  it('scores password strength across weak, medium, and strong inputs', () => {
    expect(evaluatePasswordStrength('').score).toBe(0)
    expect(evaluatePasswordStrength('12345').score).toBe(1)
    expect(evaluatePasswordStrength('123456').score).toBe(2)
    expect(evaluatePasswordStrength('Ascend12').score).toBe(3)
    expect(evaluatePasswordStrength('Ascend#2026!').score).toBe(4)
  })
})

describe('userManagementUtils - filtering, sorting, stats & URL query params', () => {
  const users: User[] = [
    makeUser({ id: 10, username: 'alice', email: 'alice@huawei.com', role: 'super_admin', is_active: true, created_at: '2026-01-05T00:00:00Z' }),
    makeUser({ id: 2, username: 'bob', email: 'bob@example.com', phone: '13800138000', role: 'admin', is_active: true, created_at: '2026-02-01T00:00:00Z' }),
    makeUser({ id: 33, username: 'charlie', email: null, role: 'user', is_active: false, created_at: '2026-03-01T00:00:00Z' }),
  ]
  const actionsGranted = new Set(['bob'])

  it('computes accurate summary counts', () => {
    expect(computeUserStats(users)).toEqual({
      total: 3,
      active: 2,
      disabled: 1,
      superAdmins: 1,
      admins: 1,
      totalAdmins: 2,
      regularUsers: 1,
    })
  })

  it('filters by keyword (username, email, phone, #id), role (including admins), status, and actions permission', () => {
    expect(
      filterUsers(users, { q: '#10', role: 'all', status: 'all', actions: 'all' }, actionsGranted).map((u) => u.id),
    ).toEqual([10])

    expect(
      filterUsers(users, { q: '13800138000', role: 'all', status: 'all', actions: 'all' }, actionsGranted).map((u) => u.id),
    ).toEqual([2])

    expect(
      filterUsers(users, { q: '', role: 'admin', status: 'all', actions: 'all' }, actionsGranted).map((u) => u.username),
    ).toEqual(['bob'])

    expect(
      filterUsers(users, { q: '', role: 'super_admin', status: 'all', actions: 'all' }, actionsGranted).map((u) => u.username),
    ).toEqual(['alice'])

    expect(
      filterUsers(users, { q: '', role: 'admins', status: 'all', actions: 'all' }, actionsGranted).map((u) => u.username),
    ).toEqual(['alice', 'bob'])

    expect(
      filterUsers(users, { q: '', role: 'all', status: 'disabled', actions: 'all' }, actionsGranted).map((u) => u.username),
    ).toEqual(['charlie'])

    expect(
      filterUsers(users, { q: '', role: 'all', status: 'all', actions: 'granted' }, actionsGranted).map((u) => u.username),
    ).toEqual(['bob'])

    expect(
      filterUsers(users, { q: '', role: 'all', status: 'all', actions: 'ungranted' }, actionsGranted).map((u) => u.username),
    ).toEqual(['alice', 'charlie'])
  })

  it('builds role filter options with live counts and keeps admin/super_admin distinct', () => {
    const emptyOpts = buildRoleFilterOptions([])
    expect(emptyOpts.map((o) => o.value)).toEqual(['all', 'super_admin', 'admin', 'user', 'admins'])
    expect(emptyOpts[2].label).toBe('管理员')

    const populatedOpts = buildRoleFilterOptions(users)
    expect(populatedOpts).toEqual([
      { label: '全部角色 (3)', value: 'all' },
      { label: '超级管理员 (1)', value: 'super_admin' },
      { label: '管理员 (1)', value: 'admin' },
      { label: '社区成员 (1)', value: 'user' },
      { label: '管理团队（含超管）(2)', value: 'admins' },
    ])
  })

  it('clamps table pagination safely when filtered totals shrink', () => {
    expect(clampTablePage(14, 21, 20)).toBe(2)
    expect(clampTablePage(1, 21, 20)).toBe(1)
    expect(clampTablePage(3, 0, 20)).toBe(1)
    expect(clampTablePage(0, 50, 20)).toBe(1)
  })

  it('parses and serializes URL query parameters safely', () => {
    const parsed = parseUserFilterParams(new URLSearchParams('q=alice&role=admins&status=active&actions=granted'))
    expect(parsed).toEqual({ q: 'alice', role: 'admins', status: 'active', actions: 'granted' })

    const fallback = parseUserFilterParams(new URLSearchParams('role=invalid_role&status=bad&actions=nope'))
    expect(fallback).toEqual({ q: '', role: 'all', status: 'all', actions: 'all' })

    expect(buildUserFilterSearchParams({ q: ' bob ', role: 'admin', status: 'all', actions: 'all' }).toString()).toBe(
      'q=bob&role=admin',
    )
    expect(buildUserFilterSearchParams({ q: '', role: 'all', status: 'all', actions: 'all' }).toString()).toBe('')
  })

  it('sorts users deterministically by username, role, status, and created_at', () => {
    expect([...users].sort(compareUsersByUsername).map((u) => u.username)).toEqual(['alice', 'bob', 'charlie'])
    expect([...users].sort(compareUsersByRole).map((u) => u.role)).toEqual(['user', 'admin', 'super_admin'])
    expect([...users].sort(compareUsersByStatus).map((u) => u.is_active)).toEqual([false, true, true])
    expect([...users].sort(compareUsersByCreatedAt).map((u) => u.id)).toEqual([10, 2, 33])
  })

  it('validates usernames, computes initials, and normalizes optional fields', () => {
    expect(USERNAME_REGEX.test('alice_01-dev')).toBe(true)
    expect(USERNAME_REGEX.test('bad name')).toBe(false)
    expect(getUserInitials('alice_chen')).toBe('AC')
    expect(getUserInitials('root')).toBe('RO')
    expect(normalizeOptionalField('  ')).toBeNull()
    expect(normalizeOptionalField(' a@b.com ')).toBe('a@b.com')
  })
})
