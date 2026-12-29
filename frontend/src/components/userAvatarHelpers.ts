import {
  ALLOWED_AVATAR_MIME_TYPES,
  MAX_AVATAR_BYTES,
  fetchAvatarObjectUrl,
  type AvatarSource,
} from '../services/auth'

export interface AvatarSourceMeta {
  source: 'custom' | 'github' | 'default'
  label: string
  color: string
}

export interface AvatarFileValidationResult {
  valid: boolean
  error?: string
}

const avatarObjectUrlCache = new Map<string, string>()
const inFlightAvatarLoads = new Map<string, Promise<string>>()

export function getAvatarInitial(username?: string | null): string {
  const trimmed = username?.trim()
  return (trimmed || 'U').charAt(0).toUpperCase()
}

export function resolveUserAvatarUrl(
  user?: { avatar_url?: string | null; github_avatar_url?: string | null } | null,
): string | null {
  const primary = user?.avatar_url?.trim()
  if (primary) return primary
  const fallback = user?.github_avatar_url?.trim()
  return fallback || null
}

export function getAvatarSourceMeta(
  avatarSource?: AvatarSource,
  hasGithubFallback = false,
): AvatarSourceMeta {
  if (avatarSource === 'custom') {
    return { source: 'custom', label: '自定义头像', color: 'blue' }
  }
  if (avatarSource === 'github' || (avatarSource === undefined && hasGithubFallback)) {
    return { source: 'github', label: 'GitHub 头像', color: 'purple' }
  }
  return { source: 'default', label: '默认头像', color: 'default' }
}

export function getAvatarResetLabel(hasGithubBound: boolean): string {
  return hasGithubBound ? '使用 GitHub 头像' : '恢复默认头像'
}

export function validateAvatarFile(
  file: Pick<File, 'type' | 'size' | 'name'>,
): AvatarFileValidationResult {
  if (!ALLOWED_AVATAR_MIME_TYPES.has(file.type)) {
    return {
      valid: false,
      error: '仅支持 PNG、JPEG、GIF 或 WebP 格式的图片',
    }
  }
  if (file.size <= 0) {
    return {
      valid: false,
      error: '所选图片文件为空，请重新选择',
    }
  }
  if (file.size > MAX_AVATAR_BYTES) {
    return {
      valid: false,
      error: '头像图片大小不能超过 2 MB',
    }
  }
  return { valid: true }
}

export function formatAvatarFileSize(bytes: number): string {
  if (bytes < 1024) return `${bytes} B`
  if (bytes < 1024 * 1024) return `${Math.max(1, Math.round(bytes / 1024))} KB`
  return `${(bytes / (1024 * 1024)).toFixed(2)} MB`
}

const PROFILE_ROLE_LABELS: Record<string, string> = {
  super_admin: '超级管理员',
  admin: '管理员',
  user: '社区成员',
}

const PROFILE_EMAIL_RE = /^[^@\s]+@[^@\s]+\.[^@\s]+$/
const PROFILE_PHONE_RE = /^[0-9+\-\s()]+$/

export function getProfileRoleLabel(role?: string | null): string {
  if (!role) return '社区成员'
  return PROFILE_ROLE_LABELS[role] || role
}

export function normalizeOptionalProfileValue(value?: string | null): string | null {
  if (typeof value !== 'string') return null
  const trimmed = value.trim()
  return trimmed ? trimmed : null
}

export function validateProfileEmail(value?: string | null): string | null {
  const trimmed = (value ?? '').trim()
  if (!trimmed) return null
  if (trimmed.length > 100) return '邮箱长度不能超过 100 个字符'
  if (!PROFILE_EMAIL_RE.test(trimmed)) return '请输入有效的邮箱地址'
  return null
}

export function validateProfilePhone(value?: string | null): string | null {
  const trimmed = (value ?? '').trim()
  if (!trimmed) return null
  if (trimmed.length > 32) return '手机号最多 32 个字符'
  if (!PROFILE_PHONE_RE.test(trimmed)) {
    return '手机号仅支持数字、空格、+、- 和括号'
  }
  const digitCount = trimmed.replace(/\D/g, '').length
  if (digitCount < 5) {
    return '手机号至少包含 5 位数字'
  }
  return null
}

export function hasProfileFieldChanges(
  currentUser: { email?: string | null; phone?: string | null } | null | undefined,
  values: { email?: string | null; phone?: string | null },
): boolean {
  return (
    normalizeOptionalProfileValue(values.email) !==
      normalizeOptionalProfileValue(currentUser?.email) ||
    normalizeOptionalProfileValue(values.phone) !==
      normalizeOptionalProfileValue(currentUser?.phone)
  )
}

export function buildProfileUpdatePayload(values: {
  email?: string | null
  phone?: string | null
}): { email: string | null; phone: string | null } {
  return {
    email: normalizeOptionalProfileValue(values.email),
    phone: normalizeOptionalProfileValue(values.phone),
  }
}

export type AccountSettingsTab = 'profile' | 'security'

export const ACCOUNT_SETTINGS_RETURN_STORAGE_KEY = 'account_settings_return_path'

export function parseAccountSettingsTab(raw?: string | null): AccountSettingsTab {
  return raw === 'security' ? 'security' : 'profile'
}

export function sanitizeAccountReturnPath(raw?: unknown): string | null {
  if (typeof raw !== 'string') return null
  const trimmed = raw.trim()
  if (!trimmed || !trimmed.startsWith('/') || trimmed.startsWith('//')) {
    return null
  }
  if (trimmed.includes('\\') || /[\r\n\t\0]/.test(trimmed)) {
    return null
  }
  const pathname = trimmed.split(/[?#]/)[0].replace(/\/+$/, '') || '/'
  if (
    pathname === '/account/settings' ||
    pathname.startsWith('/account/settings/') ||
    pathname === '/login' ||
    pathname.startsWith('/login/') ||
    pathname === '/register' ||
    pathname.startsWith('/register/') ||
    pathname === '/auth' ||
    pathname.startsWith('/auth/')
  ) {
    return null
  }
  return trimmed
}

export function getCachedAvatarObjectUrl(avatarUrl: string): string | undefined {
  return avatarObjectUrlCache.get(avatarUrl)
}

export function loadCachedAvatarObjectUrl(
  avatarUrl: string,
  fetcher: (url: string) => Promise<string> = fetchAvatarObjectUrl,
): Promise<string> {
  const cached = avatarObjectUrlCache.get(avatarUrl)
  if (cached) {
    return Promise.resolve(cached)
  }
  const existing = inFlightAvatarLoads.get(avatarUrl)
  if (existing) {
    return existing
  }
  const pending = fetcher(avatarUrl)
    .then((objectUrl) => {
      avatarObjectUrlCache.set(avatarUrl, objectUrl)
      return objectUrl
    })
    .finally(() => {
      inFlightAvatarLoads.delete(avatarUrl)
    })
  inFlightAvatarLoads.set(avatarUrl, pending)
  return pending
}

export function invalidateCachedAvatarObjectUrl(avatarUrl: string): void {
  const existing = avatarObjectUrlCache.get(avatarUrl)
  if (existing) {
    avatarObjectUrlCache.delete(avatarUrl)
    if (typeof URL !== 'undefined' && typeof URL.revokeObjectURL === 'function') {
      URL.revokeObjectURL(existing)
    }
  }
}

export function clearAvatarObjectUrlCache(): void {
  if (typeof URL !== 'undefined' && typeof URL.revokeObjectURL === 'function') {
    for (const objectUrl of avatarObjectUrlCache.values()) {
      URL.revokeObjectURL(objectUrl)
    }
  }
  avatarObjectUrlCache.clear()
  inFlightAvatarLoads.clear()
}
