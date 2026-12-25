import api from '../services/api'

export type RuleFieldType = 'workflow_branch' | 'event' | 'input' | 'run_name'
export type RuleOperator = 'equals' | 'not_equals' | 'contains' | 'not_contains' | 'prefix' | 'regex'
export type RuleLogic = 'AND' | 'OR'

export interface WorkflowRuleItem {
  field: RuleFieldType
  inputKey?: string | null
  operator: RuleOperator
  value: string
}

export interface WorkflowRuleGroup {
  id: string
  logic: RuleLogic
  conditions: WorkflowRuleItem[]
}

export interface WorkflowTrackingRule {
  id: string
  logic: RuleLogic
  conditions: WorkflowRuleItem[]
  branchName?: string | null
}

export interface WorkflowWatchRule {
  id: string
  repository: string
  workflowFile: string
  workflowBranch: string
  displayName?: string | null
  groupLogic?: RuleLogic
  ruleGroups?: WorkflowRuleGroup[]
  rules: WorkflowRuleItem[]
  branchAlias?: string | null
  trackFailures: boolean
  participateStats?: boolean
  trackingRules?: WorkflowTrackingRule[]
  participateAggregation?: boolean
  enabled: boolean
}

export interface WorkflowStatusWatchConfig {
  defaultRepository: string | null
  syncIntervalMinutes: number
  nightlySyncIntervalMinutes?: number
  nightlySyncBranchPatterns?: string | null
  syncDaysBack: number
  syncSinceAt?: string | null
  retentionDays: number
  failureTrackingRetentionDays: number
  filterEnabled: boolean
  rules: WorkflowWatchRule[]
  updatedBy?: string | null
  updatedAt?: string | null
}

export interface WorkflowYamlInputDef {
  name: string
  description: string
  type: string
  default: string | null
  options: string[]
}

export interface WorkflowYamlInputsResponse {
  repository: string
  workflowFile: string
  branch: string
  workflowName: string | null
  inputs: WorkflowYamlInputDef[]
}

export const RULE_FIELD_OPTIONS: Array<{ label: string; value: RuleFieldType }> = [
  { label: '触发事件', value: 'event' },
  { label: 'Workflow Input', value: 'input' },
  { label: '流水线名称', value: 'run_name' },
]

export const RULE_OPERATOR_OPTIONS: Array<{ label: string; symbol: string; value: RuleOperator }> = [
  { label: '等于', symbol: '=', value: 'equals' },
  { label: '不等于', symbol: '≠', value: 'not_equals' },
  { label: '包含', symbol: '包含', value: 'contains' },
  { label: '不包含', symbol: '不含', value: 'not_contains' },
  { label: '前缀', symbol: '前缀', value: 'prefix' },
  { label: '正则', symbol: '~', value: 'regex' },
]

export const RULE_VALUE_PRESETS: Partial<Record<RuleFieldType, string[]>> = {
  event: ['schedule', 'workflow_dispatch', 'pull_request', 'push', 'repository_dispatch'],
  run_name: ['Nightly-*(scheduled)', '(scheduled)', '(Daily)', '(PR)', '^Nightly-.*\\(scheduled\\)$'],
}

export const COMMON_INPUT_KEYS = [
  'request_id',
  'vllm_ascend_branch',
  'source_ref',
  'isolated_build',
  'publish',
  'os_filter',
  'target',
  'module',
  'test_frequency',
  'skip_build_image',
  'soc_version',
]

export function formatRuleItem(item: WorkflowRuleItem): string {
  const opSymbol = RULE_OPERATOR_OPTIONS.find(o => o.value === item.operator)?.symbol ?? item.operator
  if (item.field === 'input') {
    const key = item.inputKey?.trim() || '?'
    return `input.${key} ${opSymbol} ${item.value}`
  }
  const legacyLabels: Partial<Record<RuleFieldType, string>> = {
    workflow_branch: 'Workflow 分支',
  }
  const fieldLabel = RULE_FIELD_OPTIONS.find(f => f.value === item.field)?.label
    ?? legacyLabels[item.field]
    ?? item.field
  return `${fieldLabel} ${opSymbol} ${item.value}`
}

export function isNegativeRule(item: WorkflowRuleItem): boolean {
  return item.operator === 'not_equals' || item.operator === 'not_contains'
}

export function getEffectiveRuleGroups(rule: WorkflowWatchRule): WorkflowRuleGroup[] {
  const nonEmptyGroups = (rule.ruleGroups || []).filter(g => Array.isArray(g.conditions) && g.conditions.length > 0)
  if (nonEmptyGroups.length > 0) {
    return nonEmptyGroups
  }
  if (rule.rules && rule.rules.length > 0) {
    return [{ id: 'group-1', logic: 'AND', conditions: rule.rules }]
  }
  return []
}

export function formatRuleGroupsExpression(
  groups: WorkflowRuleGroup[],
  groupLogic: RuleLogic = 'OR',
): string {
  const nonEmpty = groups.filter(g => g.conditions.some(c => c.value?.trim()))
  if (nonEmpty.length === 0) return ''
  const parts = nonEmpty.map((group) => {
    const validConds = group.conditions.filter(c => c.value?.trim() && (c.field !== 'input' || c.inputKey?.trim()))
    if (validConds.length === 0) return ''
    const joined = validConds.map(formatRuleItem).join(` ${group.logic} `)
    return nonEmpty.length > 1 && validConds.length > 1 ? `(${joined})` : joined
  }).filter(Boolean)
  return parts.join(` ${groupLogic} `)
}

export function getEffectiveBranchAlias(rule: WorkflowWatchRule): string {
  const direct = rule.branchAlias?.trim()
  if (direct) return direct
  const legacy = (rule.trackingRules || []).find(
    tr => tr.branchName?.trim() && (!tr.conditions || tr.conditions.length === 0),
  )
  return legacy?.branchName?.trim() || ''
}

export function formatTrackingRuleSummary(rule: WorkflowTrackingRule): string {
  const branchText = rule.branchName?.trim()
  if (!branchText) return ''
  const validConds = (rule.conditions || []).filter(
    c => c.value?.trim() && (c.field !== 'input' || c.inputKey?.trim()),
  )
  const condText = validConds.length > 0
    ? validConds.map(formatRuleItem).join(` ${rule.logic === 'OR' ? 'OR' : 'AND'} `)
    : '全部'
  return `${condText} → ${branchText}`
}

export const WORKFLOW_WATCH_CONFIG_QUERY_KEY = ['ci', 'workflow-watch-config'] as const

export async function fetchWorkflowWatchConfig(): Promise<WorkflowStatusWatchConfig> {
  const response = await api.get<WorkflowStatusWatchConfig>('/ci/workflow-watch-config')
  return response.data
}

export async function fetchWorkflowWatchConfigSection(
  section: 'general' | 'rules',
): Promise<WorkflowStatusWatchConfig> {
  const response = await api.get<WorkflowStatusWatchConfig>('/ci/workflow-watch-config', {
    params: { section },
  })
  return response.data
}

export async function updateWorkflowWatchConfig(
  payload: WorkflowStatusWatchConfig,
): Promise<WorkflowStatusWatchConfig> {
  const response = await api.put<WorkflowStatusWatchConfig>('/ci/workflow-watch-config', payload)
  return response.data
}

export async function syncWorkflowYamlInputs(params: {
  workflowFile: string
  branch: string
  repository?: string
}): Promise<WorkflowYamlInputsResponse> {
  const response = await api.get<WorkflowYamlInputsResponse>('/ci/workflow-watch-config/workflow-inputs', {
    params: {
      workflow_file: params.workflowFile,
      branch: params.branch || 'main',
      repository: params.repository,
    },
  })
  return response.data
}

export type CIAgentApiProtocol = 'openai-completions' | 'anthropic-messages'

export interface CIAgentConfig {
  provider: string
  api: CIAgentApiProtocol
  baseURL: string
  model: string
  maxTokens: number
  automatic: boolean
  keyConfigured: boolean
}

export interface CIAgentConfigUpdatePayload {
  provider: string
  api: CIAgentApiProtocol
  baseURL: string
  model: string
  maxTokens: number
  automatic: boolean
  apiKey?: string
}

export const CI_AGENT_CONFIG_QUERY_KEY = ['ci', 'agent-config'] as const

export async function fetchCIAgentConfig(): Promise<CIAgentConfig> {
  const response = await api.get<CIAgentConfig>('/ci/agent-config')
  return response.data
}

export async function updateCIAgentConfig(
  payload: CIAgentConfigUpdatePayload,
): Promise<CIAgentConfig> {
  const response = await api.put<CIAgentConfig>('/ci/agent-config', payload)
  return response.data
}

export interface CIAgentConnectivityResult {
  ok: boolean
  latencyMs: number
  statusCode: number | null
  model: string
  message: string
}

export async function testCIAgentConfig(
  payload: CIAgentConfigUpdatePayload,
): Promise<CIAgentConnectivityResult> {
  const response = await api.post<CIAgentConnectivityResult>('/ci/agent-config/test', payload)
  return response.data
}
