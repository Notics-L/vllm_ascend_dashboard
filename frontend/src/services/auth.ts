import api from './api'

export interface LoginRequest {
  username: string
  password: string
}

export interface TokenResponse {
  access_token: string
  refresh_token: string
  token_type: string
  expires_in: number
}

export type AvatarSource = 'custom' | 'github' | null

export interface UserResponse {
  id: number
  username: string
  email: string | null
  phone?: string | null
  role: string
  roles?: string[]
  permissions?: string[]
  authorization_version?: string
  is_active: boolean
  created_at: string
  has_password?: boolean
  github_login?: string | null
  github_avatar_url?: string | null
  avatar_url?: string | null
  avatar_source?: AvatarSource
}

export interface UserAvatarResponse {
  avatar_url: string | null
  avatar_source: AvatarSource
  github_avatar_url: string | null
}

export interface UpdateMyProfilePayload {
  email?: string | null
  phone?: string | null
}

export interface GitHubOAuthStatusResponse {
  enabled: boolean
}

export interface GitHubOAuthAuthorizeRequest {
  redirect_uri?: string
  next_path?: string
}

export interface GitHubOAuthAuthorizeResponse {
  authorize_url: string
}

export interface GitHubOAuthCallbackRequest {
  code: string
  state: string
}

export interface GitHubOAuthCallbackResponse {
  mode: 'login' | 'bind'
  access_token?: string | null
  refresh_token?: string | null
  token_type: string
  expires_in?: number | null
  next_path: string
  created: boolean
  github_login?: string | null
  github_avatar_url?: string | null
  avatar_url?: string | null
  avatar_source?: AvatarSource
}

export interface RegisterRequest {
  username: string
  email: string
  password: string
}

export interface LoginStatsResponse {
  total_users: number
  active_users_today: number
  active_users_7days: number
  active_users_30days: number
  login_trend: Array<{ date: string; count: number }>
  top_users_by_login_count: Array<{ user_id: number; username: string; login_count: number }>
}

export interface FeatureUsageStatsResponse {
  total_requests: number
  feature_ranking: Array<{ feature_name: string; count: number }>
  user_activity_ranking: Array<{ user_id: number; username: string; count: number }>
  daily_trend: Array<{ date: string; count: number }>
}

export const login = async (data: LoginRequest): Promise<TokenResponse> => {
  const response = await api.post<TokenResponse>('/auth/login', data)
  return response.data
}

export const getCurrentUser = async (): Promise<UserResponse> => {
  const response = await api.get<UserResponse>('/auth/me')
  return response.data
}

export const logout = async (): Promise<{ message: string }> => {
  const response = await api.post<{ message: string }>('/auth/logout')
  return response.data
}

export const refreshToken = async (refreshToken: string): Promise<TokenResponse> => {
  const response = await api.post<TokenResponse>('/auth/refresh', null, {
    headers: {
      Authorization: `Bearer ${refreshToken}`,
    },
  })
  return response.data
}

export const changePassword = async (data: { old_password?: string; new_password: string }): Promise<{ message: string }> => {
  const response = await api.post<{ message: string }>('/auth/change-password', data)
  return response.data
}

export const getGitHubOAuthStatus = async (): Promise<GitHubOAuthStatusResponse> => {
  const response = await api.get<GitHubOAuthStatusResponse>('/auth/github/status')
  return response.data
}

export const authorizeGitHubLogin = async (
  data: GitHubOAuthAuthorizeRequest = {},
): Promise<GitHubOAuthAuthorizeResponse> => {
  const response = await api.post<GitHubOAuthAuthorizeResponse>('/auth/github/authorize', data)
  return response.data
}

export const authorizeGitHubBind = async (
  data: GitHubOAuthAuthorizeRequest = {},
): Promise<GitHubOAuthAuthorizeResponse> => {
  const response = await api.post<GitHubOAuthAuthorizeResponse>('/auth/github/bind/authorize', data)
  return response.data
}

export const completeGitHubOAuthCallback = async (
  data: GitHubOAuthCallbackRequest,
): Promise<GitHubOAuthCallbackResponse> => {
  const response = await api.post<GitHubOAuthCallbackResponse>('/auth/github/callback', data)
  return response.data
}

export const unbindGitHubAccount = async (): Promise<{ message: string }> => {
  const response = await api.delete<{ message: string }>('/auth/github/bind')
  return response.data
}

export const MAX_AVATAR_BYTES = 2 * 1024 * 1024
export const ALLOWED_AVATAR_MIME_TYPES = new Set([
  'image/png',
  'image/jpeg',
  'image/gif',
  'image/webp',
])

export function isApiAvatarUrl(avatarUrl?: string | null): boolean {
  if (!avatarUrl) return false
  const trimmed = avatarUrl.trim()
  if (!trimmed) return false
  if (/^(https?:|blob:|data:)/i.test(trimmed)) return false
  return (
    trimmed.startsWith('/api/v1/') ||
    trimmed.startsWith('/auth/avatars/') ||
    trimmed.includes('/api/v1/auth/avatars/')
  )
}

export function normalizeAvatarRequestUrl(
  avatarUrl: string,
  baseURL: string = api.defaults.baseURL ?? '/api/v1',
): string {
  const trimmed = avatarUrl.trim()
  if (!trimmed) return trimmed
  const normalizedBase = baseURL.trim().replace(/\/+$/, '')
  if (normalizedBase && trimmed.startsWith(`${normalizedBase}/`)) {
    return trimmed.slice(normalizedBase.length)
  }
  if (normalizedBase.endsWith('/api/v1') && trimmed.startsWith('/api/v1/')) {
    return trimmed.slice('/api/v1'.length)
  }
  return trimmed
}

export const uploadMyAvatar = async (file: File): Promise<UserAvatarResponse> => {
  const formData = new FormData()
  formData.append('file', file)
  const response = await api.put<UserAvatarResponse>('/auth/me/avatar', formData, {
    headers: { 'Content-Type': 'multipart/form-data' },
  })
  return response.data
}

export const deleteMyAvatar = async (): Promise<UserAvatarResponse> => {
  const response = await api.delete<UserAvatarResponse>('/auth/me/avatar')
  return response.data
}

export const updateMyProfile = async (
  data: UpdateMyProfilePayload,
): Promise<UserResponse> => {
  const payload: UpdateMyProfilePayload = {}
  if ('email' in data) {
    const trimmedEmail = typeof data.email === 'string' ? data.email.trim() : data.email
    payload.email = trimmedEmail ? trimmedEmail : null
  }
  if ('phone' in data) {
    const trimmedPhone = typeof data.phone === 'string' ? data.phone.trim() : data.phone
    payload.phone = trimmedPhone ? trimmedPhone : null
  }
  const response = await api.put<UserResponse>('/auth/me/profile', payload)
  return response.data
}

export const fetchAvatarObjectUrl = async (avatarUrl: string): Promise<string> => {
  const requestUrl = normalizeAvatarRequestUrl(avatarUrl)
  const response = await api.get<Blob>(requestUrl, {
    responseType: 'blob',
  })
  if (!(response.data instanceof Blob) || response.data.size === 0) {
    throw new Error('头像图片响应为空')
  }
  return URL.createObjectURL(response.data)
}

export const register = async (data: RegisterRequest): Promise<UserResponse> => {
  const response = await api.post<UserResponse>('/auth/register', data)
  return response.data
}

export const getLoginStats = async (days: number = 30): Promise<LoginStatsResponse> => {
  const response = await api.get<LoginStatsResponse>(`/stats/login?days=${days}`)
  return response.data
}

export const getFeatureUsageStats = async (days: number = 30): Promise<FeatureUsageStatsResponse> => {
  const response = await api.get<FeatureUsageStatsResponse>(`/stats/feature-usage?days=${days}`)
  return response.data
}
