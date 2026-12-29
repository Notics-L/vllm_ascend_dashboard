import { renderToStaticMarkup } from 'react-dom/server'
import { afterEach, describe, expect, it, vi } from 'vitest'
import {
  MAX_AVATAR_BYTES,
  isApiAvatarUrl,
  normalizeAvatarRequestUrl,
} from '../services/auth'
import UserAvatar from './UserAvatar'
import {
  buildProfileUpdatePayload,
  clearAvatarObjectUrlCache,
  getAvatarInitial,
  getAvatarResetLabel,
  getAvatarSourceMeta,
  getCachedAvatarObjectUrl,
  getProfileRoleLabel,
  hasProfileFieldChanges,
  loadCachedAvatarObjectUrl,
  normalizeOptionalProfileValue,
  parseAccountSettingsTab,
  resolveUserAvatarUrl,
  sanitizeAccountReturnPath,
  validateAvatarFile,
  validateProfileEmail,
  validateProfilePhone,
} from './userAvatarHelpers'

afterEach(() => {
  clearAvatarObjectUrlCache()
})

describe('UserAvatar component', () => {
  it('renders uppercase fallback initial when no avatar URL is provided', () => {
    const html = renderToStaticMarkup(<UserAvatar username="alice" />)
    expect(html).toContain('>A<')
    expect(html).not.toContain('<img')
  })

  it.each([undefined, null, '', '   '])('falls back to U for empty username (%s)', (username) => {
    const html = renderToStaticMarkup(<UserAvatar username={username} />)
    expect(html).toContain('>U<')
    expect(getAvatarInitial(username)).toBe('U')
  })

  it('passes external https avatar URL directly to Avatar img src', () => {
    const externalUrl = 'https://avatars.githubusercontent.com/u/42?v=4'
    const html = renderToStaticMarkup(
      <UserAvatar username="octocat" avatarUrl={externalUrl} size={32} className="user-avatar" />,
    )
    expect(html).toContain('<img')
    expect(html).toContain('src="https://avatars.githubusercontent.com/u/42?v=4"')
    expect(html).toContain('user-avatar')
  })

  it('uses fallback initial for uncached DB avatar URL and renders cached object URL synchronously', async () => {
    const apiUrl = '/api/v1/auth/avatars/7?v=1735475319'
    const uncachedHtml = renderToStaticMarkup(
      <UserAvatar username="bob" avatarUrl={apiUrl} />,
    )
    expect(uncachedHtml).toContain('>B<')
    expect(uncachedHtml).not.toContain(apiUrl)

    await loadCachedAvatarObjectUrl(apiUrl, async () => 'blob:http://localhost/avatar-7')
    const cachedHtml = renderToStaticMarkup(
      <UserAvatar username="bob" avatarUrl={apiUrl} />,
    )
    expect(cachedHtml).toContain('src="blob:http://localhost/avatar-7"')
  })
})

describe('DB avatar URL detection and normalization', () => {
  it('distinguishes authenticated API avatar paths from external and local URLs', () => {
    expect(isApiAvatarUrl('/api/v1/auth/avatars/12?v=100')).toBe(true)
    expect(isApiAvatarUrl('/auth/avatars/12?v=100')).toBe(true)
    expect(isApiAvatarUrl('/dashboard/api/v1/auth/avatars/12?v=100')).toBe(true)

    expect(isApiAvatarUrl('https://avatars.githubusercontent.com/u/12?v=4')).toBe(false)
    expect(isApiAvatarUrl('https://attacker.invalid/api/v1/auth/avatars/12')).toBe(false)
    expect(isApiAvatarUrl('blob:http://localhost:3000/abc')).toBe(false)
    expect(isApiAvatarUrl('data:image/png;base64,AAAA')).toBe(false)
    expect(isApiAvatarUrl(null)).toBe(false)
    expect(isApiAvatarUrl('')).toBe(false)
  })

  it('strips duplicate /api/v1 prefix when Axios baseURL already ends with /api/v1', () => {
    expect(normalizeAvatarRequestUrl('/api/v1/auth/avatars/5?v=123', '/api/v1')).toBe(
      '/auth/avatars/5?v=123',
    )
    expect(normalizeAvatarRequestUrl('/api/v1/auth/avatars/5?v=123', '/api/v1/')).toBe(
      '/auth/avatars/5?v=123',
    )
    expect(normalizeAvatarRequestUrl('/api/v1/auth/avatars/5?v=123', '/subpath/api/v1')).toBe(
      '/auth/avatars/5?v=123',
    )
    expect(
      normalizeAvatarRequestUrl('/api/v1/auth/avatars/5?v=123', 'https://dash.example.invalid/api/v1/'),
    ).toBe('/auth/avatars/5?v=123')
    expect(
      normalizeAvatarRequestUrl('/subpath/api/v1/auth/avatars/5?v=123', '/subpath/api/v1'),
    ).toBe('/auth/avatars/5?v=123')
  })

  it('preserves relative or full API path when no duplicate prefix exists', () => {
    expect(normalizeAvatarRequestUrl('/auth/avatars/5?v=123', '/api/v1')).toBe(
      '/auth/avatars/5?v=123',
    )
    expect(normalizeAvatarRequestUrl('/api/v1/auth/avatars/5?v=123', 'http://localhost:8000')).toBe(
      '/api/v1/auth/avatars/5?v=123',
    )
    expect(normalizeAvatarRequestUrl('/api/v1/auth/avatars/5?v=123', '')).toBe(
      '/api/v1/auth/avatars/5?v=123',
    )
  })
})

describe('avatar cache deduplication', () => {
  it('deduplicates concurrent in-flight loads and caches the resolved object URL', async () => {
    let resolveFetch: ((value: string) => void) | undefined
    const fetcher = vi.fn(
      () =>
        new Promise<string>((resolve) => {
          resolveFetch = resolve
        }),
    )

    const p1 = loadCachedAvatarObjectUrl('/api/v1/auth/avatars/9?v=1', fetcher)
    const p2 = loadCachedAvatarObjectUrl('/api/v1/auth/avatars/9?v=1', fetcher)

    expect(fetcher).toHaveBeenCalledTimes(1)
    resolveFetch?.('blob:http://localhost/avatar-9')

    const [u1, u2] = await Promise.all([p1, p2])
    expect(u1).toBe('blob:http://localhost/avatar-9')
    expect(u2).toBe('blob:http://localhost/avatar-9')
    expect(getCachedAvatarObjectUrl('/api/v1/auth/avatars/9?v=1')).toBe(
      'blob:http://localhost/avatar-9',
    )

    const u3 = await loadCachedAvatarObjectUrl('/api/v1/auth/avatars/9?v=1', fetcher)
    expect(u3).toBe('blob:http://localhost/avatar-9')
    expect(fetcher).toHaveBeenCalledTimes(1)
  })

  it('allows retries after a failed fetch without poisoning the cache', async () => {
    const failing = vi.fn(async () => {
      throw new Error('network error')
    })
    await expect(loadCachedAvatarObjectUrl('/api/v1/auth/avatars/10?v=1', failing)).rejects.toThrow(
      'network error',
    )
    expect(getCachedAvatarObjectUrl('/api/v1/auth/avatars/10?v=1')).toBeUndefined()

    const succeeding = vi.fn(async () => 'blob:http://localhost/avatar-10')
    const url = await loadCachedAvatarObjectUrl('/api/v1/auth/avatars/10?v=1', succeeding)
    expect(url).toBe('blob:http://localhost/avatar-10')
  })
})

describe('avatar source labels, priority, and file validation helpers', () => {
  it('returns accurate avatar source labels and colors', () => {
    expect(getAvatarSourceMeta('custom').label).toBe('自定义头像')
    expect(getAvatarSourceMeta('github').label).toBe('GitHub 头像')
    expect(getAvatarSourceMeta(null).label).toBe('默认头像')
    expect(getAvatarSourceMeta(null, true).label).toBe('默认头像')
    expect(getAvatarSourceMeta(undefined, true).label).toBe('GitHub 头像')
    expect(getAvatarSourceMeta(undefined, false).label).toBe('默认头像')
  })

  it('returns contextual reset button label based on GitHub binding', () => {
    expect(getAvatarResetLabel(true)).toBe('使用 GitHub 头像')
    expect(getAvatarResetLabel(false)).toBe('恢复默认头像')
  })

  it('prioritizes avatar_url over github_avatar_url', () => {
    expect(
      resolveUserAvatarUrl({
        avatar_url: '/api/v1/auth/avatars/1?v=99',
        github_avatar_url: 'https://avatars.githubusercontent.com/u/1',
      }),
    ).toBe('/api/v1/auth/avatars/1?v=99')
    expect(
      resolveUserAvatarUrl({
        avatar_url: null,
        github_avatar_url: 'https://avatars.githubusercontent.com/u/1',
      }),
    ).toBe('https://avatars.githubusercontent.com/u/1')
    expect(resolveUserAvatarUrl({ avatar_url: null, github_avatar_url: null })).toBeNull()
  })

  it('validates allowed avatar image formats and 2 MB size cap', () => {
    expect(validateAvatarFile({ name: 'a.png', type: 'image/png', size: 1024 })).toEqual({
      valid: true,
    })
    expect(validateAvatarFile({ name: 'a.webp', type: 'image/webp', size: MAX_AVATAR_BYTES })).toEqual({
      valid: true,
    })
    expect(validateAvatarFile({ name: 'bad.svg', type: 'image/svg+xml', size: 100 }).valid).toBe(
      false,
    )
    expect(
      validateAvatarFile({ name: 'huge.jpg', type: 'image/jpeg', size: MAX_AVATAR_BYTES + 1 }).valid,
    ).toBe(false)
    expect(validateAvatarFile({ name: 'empty.png', type: 'image/png', size: 0 }).valid).toBe(false)
  })
})

describe('profile editing helpers', () => {
  it('normalizes optional profile strings and detects dirty state accurately', () => {
    expect(normalizeOptionalProfileValue('  alice@example.invalid  ')).toBe('alice@example.invalid')
    expect(normalizeOptionalProfileValue('   ')).toBeNull()
    expect(normalizeOptionalProfileValue(null)).toBeNull()
    expect(normalizeOptionalProfileValue(undefined)).toBeNull()

    const user = { email: 'alice@example.invalid', phone: '13800138000' }
    expect(
      hasProfileFieldChanges(user, { email: '  alice@example.invalid ', phone: '13800138000' }),
    ).toBe(false)
    expect(
      hasProfileFieldChanges(user, { email: 'new@example.invalid', phone: '13800138000' }),
    ).toBe(true)
    expect(
      hasProfileFieldChanges(user, { email: 'alice@example.invalid', phone: '   ' }),
    ).toBe(true)
    expect(
      hasProfileFieldChanges({ email: null, phone: null }, { email: '', phone: '  ' }),
    ).toBe(false)
  })

  it('builds strictly scoped email/phone profile payload and maps role labels', () => {
    expect(
      buildProfileUpdatePayload({ email: '  dev@example.invalid ', phone: '   ' }),
    ).toEqual({
      email: 'dev@example.invalid',
      phone: null,
    })

    expect(getProfileRoleLabel('super_admin')).toBe('超级管理员')
    expect(getProfileRoleLabel('admin')).toBe('管理员')
    expect(getProfileRoleLabel('user')).toBe('社区成员')
    expect(getProfileRoleLabel(null)).toBe('社区成员')
    expect(getProfileRoleLabel('custom_role')).toBe('custom_role')
  })

  it('validates optional email and phone fields consistently with backend rules', () => {
    expect(validateProfileEmail('')).toBeNull()
    expect(validateProfileEmail('   ')).toBeNull()
    expect(validateProfileEmail('alice@example.invalid')).toBeNull()
    expect(validateProfileEmail('invalid-email')).not.toBeNull()
    expect(validateProfileEmail('no-tld@localhost')).not.toBeNull()
    expect(validateProfileEmail(`${'a'.repeat(90)}@example.invalid`)).not.toBeNull()

    expect(validateProfilePhone('')).toBeNull()
    expect(validateProfilePhone('   ')).toBeNull()
    expect(validateProfilePhone('+86 138-0013-8000')).toBeNull()
    expect(validateProfilePhone('(010) 12345678')).toBeNull()
    expect(validateProfilePhone('1234')).not.toBeNull()
    expect(validateProfilePhone('13800abc000')).not.toBeNull()
    expect(validateProfilePhone('1'.repeat(33))).not.toBeNull()
  })

  it('parses AccountSettings URL tab parameter safely', () => {
    expect(parseAccountSettingsTab(undefined)).toBe('profile')
    expect(parseAccountSettingsTab(null)).toBe('profile')
    expect(parseAccountSettingsTab('')).toBe('profile')
    expect(parseAccountSettingsTab('profile')).toBe('profile')
    expect(parseAccountSettingsTab('security')).toBe('security')
    expect(parseAccountSettingsTab('unknown')).toBe('profile')
  })

  it('sanitizes AccountSettings return paths and blocks open redirects or auth loops', () => {
    expect(sanitizeAccountReturnPath('/')).toBe('/')
    expect(sanitizeAccountReturnPath('/admin/users?role=admin&q=alice')).toBe(
      '/admin/users?role=admin&q=alice',
    )
    expect(sanitizeAccountReturnPath(' /ci/runs/42?view=summary#logs ')).toBe(
      '/ci/runs/42?view=summary#logs',
    )

    expect(sanitizeAccountReturnPath('https://evil.invalid/phish')).toBeNull()
    expect(sanitizeAccountReturnPath('http://evil.invalid/')).toBeNull()
    expect(sanitizeAccountReturnPath('//evil.invalid/path')).toBeNull()
    expect(sanitizeAccountReturnPath('/\\evil.invalid')).toBeNull()
    expect(sanitizeAccountReturnPath('javascript:alert(1)')).toBeNull()
    expect(sanitizeAccountReturnPath('/account/settings')).toBeNull()
    expect(sanitizeAccountReturnPath('/account/settings?tab=security')).toBeNull()
    expect(sanitizeAccountReturnPath('/account/settings/')).toBeNull()
    expect(sanitizeAccountReturnPath('/login')).toBeNull()
    expect(sanitizeAccountReturnPath('/login?from=/')).toBeNull()
    expect(sanitizeAccountReturnPath('/register')).toBeNull()
    expect(sanitizeAccountReturnPath('/auth/github/callback?code=1&state=2')).toBeNull()
    expect(sanitizeAccountReturnPath('')).toBeNull()
    expect(sanitizeAccountReturnPath('   ')).toBeNull()
    expect(sanitizeAccountReturnPath(null)).toBeNull()
    expect(sanitizeAccountReturnPath(undefined)).toBeNull()
  })
})
