import api from './api'
import type { AvatarSource } from './auth'

// ============ Types ============

export type UserRole = 'user' | 'admin' | 'super_admin'

export interface User {
  id: number
  username: string
  email: string | null
  phone?: string | null
  role: string // 'user' | 'admin' | 'super_admin'
  is_active: boolean
  created_at: string
  has_password?: boolean
  github_login?: string | null
  github_avatar_url?: string | null
  avatar_url?: string | null
  avatar_source?: AvatarSource
}

export type UserItem = User

export interface UserCreate {
  username: string
  email?: string | null
  password: string
}

export interface UserUpdate {
  email?: string | null
  phone?: string | null
}

// ============ API Functions ============

/**
 * 获取用户列表（仅超级管理员）
 */
export const getUsers = async (): Promise<User[]> => {
  const response = await api.get<User[]>('/users')
  return response.data
}

/**
 * 获取用户详情
 */
export const getUser = async (userId: number): Promise<User> => {
  const response = await api.get<User>(`/users/${userId}`)
  return response.data
}

/**
 * 创建用户（仅超级管理员）
 */
export const createUser = async (data: UserCreate): Promise<User> => {
  const trimmedEmail = typeof data.email === 'string' ? data.email.trim() : data.email
  const payload: UserCreate = {
    username: data.username.trim(),
    password: data.password,
    ...(trimmedEmail ? { email: trimmedEmail } : {}),
  }
  const response = await api.post<User>('/users', payload)
  return response.data
}

/**
 * 更新用户信息
 */
export const updateUser = async (userId: number, data: UserUpdate): Promise<User> => {
  const payload: UserUpdate = {}
  if ('email' in data) {
    const trimmedEmail = typeof data.email === 'string' ? data.email.trim() : data.email
    payload.email = trimmedEmail ? trimmedEmail : null
  }
  if ('phone' in data) {
    const trimmedPhone = typeof data.phone === 'string' ? data.phone.trim() : data.phone
    payload.phone = trimmedPhone ? trimmedPhone : null
  }
  const response = await api.put<User>(`/users/${userId}`, payload)
  return response.data
}

export const setUserStatus = async (userId: number, isActive: boolean, reason: string): Promise<void> => {
  await api.patch(`/users/${userId}/status`, { is_active: isActive, reason: reason.trim() })
}

export const batchUserStatus = async (ids: number[], isActive: boolean, reason: string) => {
  await api.post('/users/batch-status', { ids, is_active: isActive, reason: reason.trim() })
}

export const terminateSessions = async (id: number) => {
  await api.delete(`/users/${id}/sessions`)
}

/**
 * 删除用户（仅超级管理员）
 */
export const deleteUser = async (userId: number): Promise<{ message: string }> => {
  const response = await api.delete<{ message: string }>(`/users/${userId}`)
  return response.data
}

/**
 * 重置用户密码（管理员权限）
 */
export const resetUserPassword = async (userId: number, newPassword: string): Promise<{ message: string }> => {
  const response = await api.put<{ message: string }>(`/users/${userId}/password`, {
    new_password: newPassword,
  })
  return response.data
}

// ============ Import Types ============

export interface UserImportParseResult {
  columns: string[]
  rows: Record<string, string>[]
  total: number
  sheet_name: string
}

export interface UserImportRow {
  row_number: number
  username_raw: string
  email_raw: string
  password?: string
}

export interface UserImportRequest {
  rows: UserImportRow[]
  default_password: string
  username_rules: {
    lowercase: boolean
    remove_spaces: boolean
    remove_special: boolean
  }
}

export interface UserImportPreviewRow {
  row_number: number
  source_username: string
  source_email: string
  username: string
  email: string
  password: string
  role: string
  status: 'ok' | 'renamed' | 'invalid' | 'update'
  renamed: boolean
  messages: string[]
}

export interface UserImportPreviewResult {
  rows: UserImportPreviewRow[]
  total: number
  valid_count: number
  renamed_count: number
  invalid_count: number
  updated_count: number
}

export interface UserImportExecuteResult {
  created: number
  updated: number
  skipped: number
  failed: number
  errors: string[]
}

/**
 * 解析 Excel 文件
 */
export const parseUsersImportFile = async (file: File): Promise<UserImportParseResult> => {
  const formData = new FormData()
  formData.append('file', file)
  const response = await api.post<UserImportParseResult>('/users/import/parse', formData, {
    headers: { 'Content-Type': 'multipart/form-data' },
  })
  return response.data
}

/**
 * 预览导入结果
 */
export const previewUsersImport = async (data: UserImportRequest): Promise<UserImportPreviewResult> => {
  const response = await api.post<UserImportPreviewResult>('/users/import/preview', data)
  return response.data
}

/**
 * 执行批量导入
 */
export const executeUsersImport = async (data: UserImportRequest): Promise<UserImportExecuteResult> => {
  const response = await api.post<UserImportExecuteResult>('/users/import/execute', data)
  return response.data
}
