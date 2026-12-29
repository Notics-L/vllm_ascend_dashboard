import axios from 'axios'
import api from './api'

export const formatWorkflowActionDetail = (value: unknown): string => {
  if (typeof value === 'string') return value
  if (Array.isArray(value)) {
    return value
      .map((item) => {
        if (item && typeof item === 'object') {
          const entry = item as { loc?: unknown[]; msg?: string }
          const location = Array.isArray(entry.loc)
            ? `${entry.loc.join('.')}: `
            : ''
          return `${location}${entry.msg || JSON.stringify(item)}`
        }
        return String(item)
      })
      .join('\n')
  }
  if (value && typeof value === 'object') return JSON.stringify(value)
  return value == null ? '' : String(value)
}

export const getWorkflowActionError = (error: unknown): string => {
  if (axios.isAxiosError(error)) {
    const data = error.response?.data as
      | { msg?: unknown; detail?: unknown }
      | undefined
    return (
      formatWorkflowActionDetail(data?.msg) ||
      formatWorkflowActionDetail(data?.detail) ||
      error.message
    )
  }
  return error instanceof Error ? error.message : String(error)
}

// An older API may match the literal "/quick" against "/{function_id}".
// Do not apply this message to actual function ID validation failures.
export const getQuickActionLoadError = (error: unknown): string => {
  if (axios.isAxiosError(error)) {
    const { status, data } = error.response ?? {}
    const idMismatch = status === 422 && Array.isArray(data?.detail) &&
      data.detail.some((entry: { loc?: unknown[]; type?: string }) =>
        entry?.type === 'int_parsing' && Array.isArray(entry.loc) && entry.loc.join('.') === 'path.function_id')
    if (status === 404 || idMismatch) {
      return '当前服务未提供兼容的快捷执行接口，请检查后端版本。'
    }
  }
  return getWorkflowActionError(error)
}

export interface WorkflowActionResult {
  success: boolean
  status_code: number | null
  output: string
  run_url: string | null
}

export interface WorkflowActionLog {
  action: string
  function_status: 'queued' | 'running' | 'failed' | 'succeeded' | null
  github_runs: { repository: string; workflow: string; run_id: string | null }[]
  id: number
  username: string
  command_text: string
  created_at: string
}

export interface WorkflowActionLogPage {
  total: number
  page: number
  page_size: number
  items: WorkflowActionLog[]
}

export interface WorkflowActionPermission {
  username: string
  actions_permission: boolean
  granted_by: string
  created_at: string
}

export const getWorkflowActionLogs = async (
  page: number,
): Promise<WorkflowActionLogPage> => {
  const response = await api.get<WorkflowActionLogPage>(
    '/workflow-actions/logs',
    {
      params: { page, page_size: 20 },
    },
  )
  return response.data
}

export interface WorkflowActionCredentialStatus {
  configured: boolean
  updated_at: string | null
  updated_by: string | null
}

export const getActionsCredentialStatus =
  async (): Promise<WorkflowActionCredentialStatus> => {
    const response = await api.get<WorkflowActionCredentialStatus>(
      '/workflow-actions/admin/credential',
    )
    return response.data
  }

export const saveActionsCredential = async (
  token: string,
): Promise<WorkflowActionCredentialStatus> => {
  const response = await api.put<WorkflowActionCredentialStatus>(
    '/workflow-actions/admin/credential',
    { token },
  )
  return response.data
}

export const clearActionsCredential =
  async (): Promise<WorkflowActionCredentialStatus> => {
    const response = await api.delete<WorkflowActionCredentialStatus>(
      '/workflow-actions/admin/credential',
    )
    return response.data
  }

export const testActionsCredential =
  async (): Promise<WorkflowActionResult> => {
    const response = await api.post<WorkflowActionResult>(
      '/workflow-actions/admin/credential/test',
    )
    return response.data
  }

export interface WorkflowActionGitHubPolicy {
  blocked_methods: string[]
  blocked_paths: string[]
  updated_at: string | null
  updated_by: string | null
}

export const getActionsGitHubPolicy =
  async (): Promise<WorkflowActionGitHubPolicy> => {
    const response = await api.get<WorkflowActionGitHubPolicy>(
      '/workflow-actions/admin/github-policy',
    )
    return response.data
  }

export const saveActionsGitHubPolicy = async (data: {
  blocked_methods: string[]
  blocked_paths: string[]
}): Promise<WorkflowActionGitHubPolicy> => {
  const response = await api.put<WorkflowActionGitHubPolicy>(
    '/workflow-actions/admin/github-policy',
    data,
  )
  return response.data
}

export const getAdminPermissions = async (): Promise<
  WorkflowActionPermission[]
> => {
  const response = await api.get<{ items: WorkflowActionPermission[] }>(
    '/workflow-actions/admin/permissions',
  )
  return response.data.items
}

export interface WorkflowActionPermissionBatchResult {
  user_count: number
  created_count: number
  skipped_count: number
  message: string
}

export const createAdminPermission = async (data: {
  usernames: string[]
  actions_permission: boolean
}): Promise<WorkflowActionPermissionBatchResult> => {
  const response = await api.post<WorkflowActionPermissionBatchResult>(
    '/workflow-actions/admin/permissions',
    data,
  )
  return response.data
}

export const updateUserPermissions = async (
  username: string,
  actionsPermission: boolean,
): Promise<void> => {
  await api.put(
    `/workflow-actions/admin/permissions/users/${encodeURIComponent(username)}`,
    {
      actions_permission: actionsPermission,
    },
  )
}

export interface WorkflowSchedule {
  id: number
  name: string
  workflow_path: string
  ref: string
  inputs_yaml: string
  cron_expression: string
  cron_preview_expression: string | null
  timezone: string
  enabled: boolean
  setter_username: string
  created_at: string
  updated_at: string
  last_run_at: string | null
  last_output: string | null
  last_submission_status: 'submitted' | 'failed' | 'unknown' | null
  next_run_at: string | null
}

export interface WorkflowSchedulePayload {
  name: string
  workflow_path: string
  ref: string
  inputs_yaml: string
  cron_expression: string
  enabled: boolean
}

export const getSchedules = async (): Promise<WorkflowSchedule[]> => {
  const response = await api.get<{ items: WorkflowSchedule[] }>(
    '/workflow-actions/schedules',
  )
  return response.data.items
}

export const getCronPreview = async (expression: string): Promise<string> => {
  const response = await api.get<{ expression: string }>(
    '/workflow-actions/schedules/cron-preview',
    { params: { expression } },
  )
  return response.data.expression
}

export const createSchedule = async (
  data: WorkflowSchedulePayload,
): Promise<WorkflowSchedule> => {
  const response = await api.post<WorkflowSchedule>(
    '/workflow-actions/schedules',
    data,
  )
  return response.data
}

export const deleteSchedules = async (ids: number[]): Promise<number> => {
  const response = await api.delete<{ deleted: number }>('/workflow-actions/schedules', { data: { ids } })
  return response.data.deleted
}

export const updateSchedule = async (
  id: number,
  data: WorkflowSchedulePayload,
): Promise<WorkflowSchedule> => {
  const response = await api.put<WorkflowSchedule>(
    `/workflow-actions/schedules/${id}`,
    data,
  )
  return response.data
}

export const setScheduleEnabled = async (
  id: number,
  enabled: boolean,
): Promise<void> => {
  await api.patch(`/workflow-actions/schedules/${id}/enabled`, { enabled })
}

export const triggerSchedule = async (
  id: number,
): Promise<WorkflowActionResult> => {
  const response = await api.post<WorkflowActionResult>(
    `/workflow-actions/schedules/${id}/trigger`,
  )
  return response.data
}

export const getMyActionsPermission = async (): Promise<boolean> => {
  const response = await api.get<{ allowed: boolean }>(
    '/workflow-actions/operation-permission',
  )
  return response.data.allowed
}

// ==================== 命令定时任务 ====================

export interface CommandSchedule {
  id: number
  function_id: number
  function_name: string | null
  event: Record<string, unknown>
  kind: 'once' | 'daily' | 'weekly'
  run_at: string | null
  time_hhmm: string | null
  weekdays: number[]
  enabled: boolean
  setter_username: string
  next_run_at: string | null
  last_run_at: string | null
  last_ok: boolean | null
  last_msg: string | null
  // 生效分组：手动归属优先，否则取参数里的 BRANCH，都没有为“其他”
  group: string
  group_name: string | null
  created_at: string
  updated_at: string
}

export interface CommandSchedulePayload {
  function_id: number
  event: Record<string, unknown>
  kind: 'once' | 'daily' | 'weekly'
  run_at?: string | null
  time_hhmm?: string | null
  weekdays?: number[]
  enabled: boolean
}

export const getCommandSchedules = async (): Promise<CommandSchedule[]> => {
  const response = await api.get<{ items: CommandSchedule[] }>(
    '/workflow-actions/command-schedules',
  )
  return response.data.items
}

export const createCommandSchedule = async (
  data: CommandSchedulePayload,
): Promise<CommandSchedule> => {
  const response = await api.post<CommandSchedule>(
    '/workflow-actions/command-schedules',
    data,
  )
  return response.data
}

export const updateCommandSchedule = async (
  id: number,
  data: CommandSchedulePayload,
): Promise<CommandSchedule> => {
  const response = await api.put<CommandSchedule>(
    `/workflow-actions/command-schedules/${id}`,
    data,
  )
  return response.data
}

export const setCommandScheduleEnabled = async (
  id: number,
  enabled: boolean,
): Promise<CommandSchedule> => {
  const response = await api.patch<CommandSchedule>(
    `/workflow-actions/command-schedules/${id}/enabled`,
    { enabled },
  )
  return response.data
}

export const deleteCommandSchedule = async (id: number): Promise<void> => {
  await api.delete(`/workflow-actions/command-schedules/${id}`)
}

export const triggerCommandSchedule = async (id: number): Promise<number> => {
  const response = await api.post<{ id: number }>(
    `/workflow-actions/command-schedules/${id}/trigger`,
  )
  return response.data.id
}

export interface CommandScheduleGroup {
  id: number
  name: string
}

export const getCommandScheduleGroups = async (): Promise<CommandScheduleGroup[]> => {
  const response = await api.get<{ items: CommandScheduleGroup[] }>(
    '/workflow-actions/command-schedule-groups',
  )
  return response.data.items
}

export const createCommandScheduleGroup = async (name: string): Promise<CommandScheduleGroup> => {
  const response = await api.post<CommandScheduleGroup>(
    '/workflow-actions/command-schedule-groups',
    { name },
  )
  return response.data
}

export const deleteCommandScheduleGroup = async (id: number): Promise<void> => {
  await api.delete(`/workflow-actions/command-schedule-groups/${id}`)
}

// null 表示清除手动归属，回到按分支参数自动归组
export const setCommandScheduleGroup = async (
  id: number,
  groupName: string | null,
): Promise<CommandSchedule> => {
  const response = await api.patch<CommandSchedule>(
    `/workflow-actions/command-schedules/${id}/group`,
    { group_name: groupName },
  )
  return response.data
}
