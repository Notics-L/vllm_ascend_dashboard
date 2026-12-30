import { useCallback, useEffect, useState, type ReactNode } from 'react'
import { canVisit, type Can } from '../utils/routeAccess'
import type { NavItem } from './navigation'

export interface CommandEntry {
  path: string
  title: string
  sectionKey: string
  sectionName: string
  groupName?: string
  trail: string[]
  icon?: ReactNode
  keywords: string[]
}

export interface EntityShortcut {
  path: string
  title: string
  subtitle: string
  badge: 'PR' | 'Run' | 'Job' | 'Model'
}

export type QuickActionId =
  | 'toggle-theme'
  | 'open-appearance'
  | 'jump-ai-diagnosis'
  | 'switch-home-view'

export interface QuickActionCommand {
  id: QuickActionId
  title: string
  subtitle: string
  badge: string
  keywords: string[]
  targetPath?: string
  preloadPath?: string
}

export interface QuickActionContext {
  navTheme: 'light' | 'realDark'
  isShortcutsHome: boolean
}

export const PINNED_PATHS_STORAGE_KEY = 'vllm_dashboard_pinned_paths_v1'
export const RECENT_PATHS_STORAGE_KEY = 'vllm_dashboard_recent_paths_v1'
export const SHORTCUTS_CHANGED_EVENT = 'vllm-dashboard:shortcuts-changed'
export const OPEN_COMMAND_PALETTE_EVENT = 'vllm-dashboard:open-command-palette'
export const OPEN_APPEARANCE_SETTINGS_EVENT = 'vllm-dashboard:open-appearance-settings'
export const TOGGLE_THEME_EVENT = 'vllm-dashboard:toggle-theme'

export const MAX_RECENT_PATHS = 8
export const MAX_PINNED_PATHS = 8

export const DEFAULT_RECOMMENDED_PATHS: readonly string[] = [
  '/pr-pipeline',
  '/ci/workflow-status',
  '/ci/daily-failure',
  '/models',
  '/resources',
  '/issue-diagnosis',
]

const ROUTE_KEYWORDS: Record<string, readonly string[]> = {
  '/': ['home', 'dashboard', 'workspace', 'overview', '首页', '工作台', '总览', '运营总览'],
  '/main2main/upgrades': ['main2main', 'm2m', 'commit', 'tag', '升级', '适配', '版本'],
  '/main2main/bugfix': ['main2main', 'm2m', 'bugfix', '适配', '工单'],
  '/pr-pipeline': ['pr', 'pull request', 'pipeline', 'merge', '评审', '合入', '流水线'],
  '/pr-pipeline/kanban': ['kanban', '阶段', 'CI 状态'],
  '/pr-pipeline/list': ['list', '筛选', '搜索'],
  '/pr-pipeline/metrics': ['metrics', '评审耗时', '合入耗时', '周期', 'P50', 'P90'],
  '/pr-pipeline/contributors': ['contributors', '贡献者', 'author', 'reviewer'],
  '/ci/config': ['ci', 'config', 'rule', 'workflow', '配置', '规则', '关注'],
  '/ci/daily-report': ['ci', 'report', 'daily', 'summary', '综合报告', '日报'],
  '/ci/nightly-cases': ['ci', 'nightly', 'cases', 'test', '夜间', '用例'],
  '/ci/workflow-status': ['ci', 'workflow', 'status', 'run', 'actions', '状态', '运行', '分支'],
  '/ci/daily-failure': ['ci', 'failure', 'daily', 'tracking', 'error', '失败', '追踪', '排查'],
  '/ci/agent-evaluation': ['ci', 'agent', 'ai', 'evaluation', '评价', '评估'],
  '/runners': ['runner', 'runners', 'machine', 'node', 'npu', 'host', '机器', '节点', '执行器'],
  '/workflow-actions/commands': ['actions', 'command', 'trigger', 'dispatch', '命令', '触发'],
  '/workflow-actions/schedules': ['actions', 'schedule', 'cron', '定时', '任务', '计划'],
  '/workflow-actions/logs': ['actions', 'log', 'audit', 'history', '操作日志', '记录'],
  '/image-build': ['image', 'docker', 'build', 'container', '镜像', '构建'],
  '/image-build-monitor': ['workflow', 'nightly', 'smoke', 'image', 'monitor', '定时', '冒烟', '镜像', '监控'],
  '/daily-pipeline/overview': ['daily', 'pipeline', 'overview', '每日', '概览'],
  '/daily-pipeline/configuration': ['daily', 'pipeline', 'config', 'schedule', '配置', '调度'],
  '/daily-pipeline/cases': ['daily', 'cases', 'test', '用例'],
  '/daily-pipeline/collection': ['daily', 'collection', 'collect', '采集'],
  '/daily-pipeline/issue-tracking': ['daily', 'issue', 'tracking', 'bug', '问题', '跟踪'],
  '/daily-pipeline/agent-evaluation': ['daily', 'agent', 'evaluation', '评价'],
  '/release-management': ['release', 'artifact', 'build', 'wheel', '发布件', '发版'],
  '/contributor-board': ['contributor', 'author', 'stats', '贡献者', '分析'],
  '/test-board': ['test', 'observability', 'quality', 'coverage', '测试', '质量'],
  '/models': ['model', 'models', 'matrix', 'support', 'feature', 'llm', '模型', '验证', '支持矩阵', '互操作'],
  '/upstream-test': ['upstream', 'vllm', 'test', '上游', '测试'],
  '/issue-board': ['issue', 'bug', 'github', '看板', '缺陷'],
  '/code-metrics': ['code', 'metrics', 'health', 'loc', '代码', '健康', '度量'],
  '/resources': ['resource', 'npu', 'gpu', 'compute', 'occupancy', 'cluster', '算力', '资源', '占用'],
  '/alert-rules': ['alert', 'rule', 'alarm', 'notify', '告警', '规则'],
  '/issue-diagnosis': ['ai', 'diagnosis', 'debug', 'troubleshoot', '快速诊断', '问题定位', '排查'],
  '/logs': ['log', 'logs', 'console', '日志', '中心'],
  '/admin/users': ['admin', 'user', 'users', 'member', 'members', 'role', 'roles', 'iam', 'account', 'accounts', '用户管理', '用户', '成员', '账号', '角色', '权限'],
  '/admin/users/permissions': ['admin', 'permission', 'permissions', 'actions', 'auth', 'rbac', 'role', 'grant', '权限与授权', '权限中心', '权限', '授权', '角色', '矩阵'],
  '/admin/users/stats': ['admin', 'user', 'stats', 'analytics', 'usage', 'dau', 'active', '使用统计', '用户统计', '活跃', '统计'],
  '/admin/project-board-config': ['admin', 'project', 'board', 'config', '项目看板配置', '看板配置'],
  '/admin/ci-board-config': ['admin', 'ci', 'board', 'config', 'CI 看板配置', '看板配置'],
  '/admin/model-board-config': ['admin', 'model', 'board', 'config', '模型看板配置', '看板配置'],
  '/admin/resource-dashboard-config': ['admin', 'resource', 'board', 'config', '资源看板配置', '看板配置'],
  '/admin/system': ['admin', 'system', 'config', 'settings', 'llm', 'sync', 'skills', '系统配置', '系统', '配置', '管理'],
  '/admin/notifications': ['admin', 'notification', 'smtp', 'email', 'feishu', 'dingtalk', '通知', '通知服务', '邮件'],
  '/admin/daily-report': ['admin', 'daily', 'report', 'push', 'email', '运行日报推送', '每日运行报告', '日报', '推送'],
  '/admin/github-operations': ['admin', 'github', 'operations', 'audit', 'log', '操作记录', '审计'],
  '/admin/feedback': ['admin', 'feedback', 'suggestion', 'bug', 'issue', '意见反馈', '反馈', '建议', '吐槽', '问题'],
}

export function normalizeCommandPath(rawPath: string): string {
  const trimmed = rawPath.trim()
  if (!trimmed || trimmed === '/') return '/'
  return trimmed.replace(/\/+$/, '')
}

export function flattenNavigationCommands(items: NavItem[]): CommandEntry[] {
  const entries: CommandEntry[] = []
  const seen = new Set<string>()

  function pushEntry(entry: CommandEntry) {
    const normalized = normalizeCommandPath(entry.path)
    if (seen.has(normalized)) return
    seen.add(normalized)
    entries.push({ ...entry, path: normalized })
  }

  function visit(
    nodes: NavItem[],
    section?: { key: string; name: string; icon?: ReactNode },
    group?: { name: string; icon?: ReactNode },
    trail: string[] = [],
  ) {
    for (const item of nodes) {
      const name = item.name || ''
      const key = item.key || item.path || name
      const activeSection = section ?? { key, name, icon: item.icon }
      const nextTrail = [...trail, name].filter(Boolean)

      if (item.children?.length) {
        const nextGroup = section ? { name, icon: item.icon ?? section.icon } : undefined
        visit(item.children, activeSection, nextGroup, nextTrail)
      } else if (item.path) {
        const normalizedPath = normalizeCommandPath(item.path)
        const baseKeywords = ROUTE_KEYWORDS[normalizedPath] ?? []
        pushEntry({
          path: normalizedPath,
          title: name,
          sectionKey: activeSection.key,
          sectionName: activeSection.name,
          groupName: group?.name,
          trail: nextTrail,
          icon: item.icon ?? group?.icon ?? activeSection.icon,
          keywords: Array.from(new Set([...baseKeywords, ...nextTrail, normalizedPath])),
        })
      }
    }
  }

  visit(items)
  return entries
}

export function parseEntityShortcut(rawQuery: string, can: Can): EntityShortcut | null {
  const entity = parseEntity(rawQuery)
  return entity && canVisit(entity.path, can) ? entity : null
}

function parseEntity(rawQuery: string): EntityShortcut | null {
  const query = rawQuery.trim()
  if (!query) return null

  const prExplicit = query.match(/^(?:#|pr[\s#/-]*)(\d{1,7})$/i)
  if (prExplicit) {
    const id = prExplicit[1]
    return {
      path: `/pr-pipeline/${id}`,
      title: `直达 PR #${id}`,
      subtitle: `打开 PR 流水线详情 (/pr-pipeline/${id})`,
      badge: 'PR',
    }
  }

  const runExplicit = query.match(/^run[\s#/-]*(\d{5,15})$/i)
  if (runExplicit) {
    const id = runExplicit[1]
    return {
      path: `/ci/runs/${id}`,
      title: `直达 CI Run #${id}`,
      subtitle: `打开 Workflow 运行详情 (/ci/runs/${id})`,
      badge: 'Run',
    }
  }

  const jobExplicit = query.match(/^job[\s#/-]*(\d{4,15})$/i)
  if (jobExplicit) {
    const id = jobExplicit[1]
    return {
      path: `/ci/jobs/${id}`,
      title: `直达 CI Job #${id}`,
      subtitle: `打开 Job 执行详情 (/ci/jobs/${id})`,
      badge: 'Job',
    }
  }

  const modelExplicit = query.match(/^model[\s#/-]*(\d{1,7})$/i)
  if (modelExplicit) {
    const id = modelExplicit[1]
    return {
      path: `/models/${id}`,
      title: `直达模型 #${id}`,
      subtitle: `打开模型验证详情 (/models/${id})`,
      badge: 'Model',
    }
  }

  // Bare 8-13 digit numbers match GitHub Actions Run IDs.
  const bareRunId = query.match(/^(\d{8,13})$/)
  if (bareRunId) {
    const id = bareRunId[1]
    return {
      path: `/ci/runs/${id}`,
      title: `直达 CI Run #${id}`,
      subtitle: `打开 Workflow 运行详情 (/ci/runs/${id})`,
      badge: 'Run',
    }
  }

  // Bare 1-7 digit numbers match PR numbers.
  const barePrId = query.match(/^(\d{1,7})$/)
  if (barePrId) {
    const id = barePrId[1]
    return {
      path: `/pr-pipeline/${id}`,
      title: `直达 PR #${id}`,
      subtitle: `打开 PR 流水线详情 (/pr-pipeline/${id})`,
      badge: 'PR',
    }
  }

  return null
}

function isSubsequence(needle: string, haystack: string): boolean {
  let i = 0
  for (let j = 0; j < haystack.length && i < needle.length; j += 1) {
    if (haystack[j] === needle[i]) i += 1
  }
  return i === needle.length
}

function scoreToken(entry: CommandEntry, token: string): number {
  const title = entry.title.toLowerCase()
  const section = entry.sectionName.toLowerCase()
  const group = (entry.groupName || '').toLowerCase()
  const path = entry.path.toLowerCase()
  const keywords = entry.keywords.map(k => k.toLowerCase())

  if (title === token) return 120
  if (title.startsWith(token)) return 100
  if (title.includes(token)) return 85
  if (keywords.some(k => k === token)) return 75
  if (keywords.some(k => k.startsWith(token))) return 65
  if (group.includes(token) || section.includes(token)) return 55
  if (keywords.some(k => k.includes(token))) return 45
  if (path.includes(token)) return 35
  if (token.length >= 2 && (isSubsequence(token, title) || isSubsequence(token, path))) return 20
  return 0
}

export function filterCommandItems(entries: CommandEntry[], rawQuery: string): CommandEntry[] {
  const tokens = rawQuery
    .trim()
    .toLowerCase()
    .split(/\s+/)
    .filter(Boolean)

  if (tokens.length === 0) return entries

  const scored: Array<{ entry: CommandEntry; score: number }> = []
  for (const entry of entries) {
    let total = 0
    let matchedAll = true
    for (const token of tokens) {
      const tokenScore = scoreToken(entry, token)
      if (tokenScore === 0) {
        matchedAll = false
        break
      }
      total += tokenScore
    }
    if (matchedAll) {
      scored.push({ entry, score: total })
    }
  }

  scored.sort((a, b) => b.score - a.score)
  return scored.map(item => item.entry)
}

export function buildQuickActions(context: QuickActionContext, can: Can): QuickActionCommand[] {
  const isDark = context.navTheme === 'realDark'
  const homeAction: QuickActionCommand = context.isShortcutsHome
    ? {
        id: 'switch-home-view',
        title: '切换首页 · 运营总览',
        subtitle: '当前：快捷工作台 · 返回全局运营总览 (/)',
        badge: '首页',
        targetPath: '/',
        preloadPath: '/',
        keywords: ['运营总览', 'overview', '总览', '首页', 'home', 'dashboard', '切换首页'],
      }
    : {
        id: 'switch-home-view',
        title: '切换首页 · 快捷工作台',
        subtitle: '查看已固定常用、最近访问与模块直达 (/?view=shortcuts)',
        badge: '首页',
        targetPath: '/?view=shortcuts',
        preloadPath: '/',
        keywords: ['快捷工作台', 'shortcuts', '工作台', '常用', '首页', 'home', '切换首页'],
      }

  const actions: QuickActionCommand[] = [
    {
      id: 'toggle-theme',
      title: isDark ? '切换到亮色主题' : '切换到暗黑主题',
      subtitle: isDark ? '当前：暗黑风格 · 立即切换为亮色风格' : '当前：亮色风格 · 立即切换为暗黑风格',
      badge: '主题',
      keywords: [
        '暗色', '暗黑', '亮色', '浅色', '深色', '夜间', '主题', '切换主题',
        'dark', 'light', 'realdark', 'theme', 'mode',
      ],
    },
    {
      id: 'open-appearance',
      title: '打开界面外观',
      subtitle: '调整整体风格、主题色与侧边栏宽度',
      badge: '外观',
      keywords: [
        '外观', '界面外观', '主题色', '颜色', '侧边栏', '宽度', '设置',
        'appearance', 'theme', 'color', 'sider', 'settings',
      ],
    },
    {
      id: 'jump-ai-diagnosis',
      title: 'AI 快速诊断',
      subtitle: '直达 AI 问题定位工作台 (/issue-diagnosis)',
      badge: '诊断',
      targetPath: '/issue-diagnosis',
      preloadPath: '/issue-diagnosis',
      keywords: [
        '诊断', '快速诊断', 'ai', '问题定位', '排查', '失败分析',
        'diagnosis', 'debug', 'troubleshoot',
      ],
    },
    homeAction,
  ]
  return actions.filter(action => !action.targetPath || canVisit(action.targetPath, can))
}

function scoreQuickActionToken(action: QuickActionCommand, token: string): number {
  const title = action.title.toLowerCase()
  const subtitle = action.subtitle.toLowerCase()
  const badge = action.badge.toLowerCase()
  const targetPath = (action.targetPath || '').toLowerCase()
  const keywords = action.keywords.map(k => k.toLowerCase())

  if (title === token) return 120
  if (title.startsWith(token)) return 100
  if (title.includes(token)) return 85
  if (keywords.some(k => k === token)) return 80
  if (keywords.some(k => k.startsWith(token))) return 68
  if (badge === token) return 60
  if (keywords.some(k => k.includes(token))) return 48
  if (subtitle.includes(token)) return 36
  if (targetPath && targetPath.includes(token)) return 30
  if (token.length >= 2 && isSubsequence(token, title)) return 20
  return 0
}

export function filterQuickActions(
  actions: QuickActionCommand[],
  rawQuery: string,
): QuickActionCommand[] {
  const tokens = rawQuery
    .trim()
    .toLowerCase()
    .split(/\s+/)
    .filter(Boolean)

  if (tokens.length === 0) return actions

  const scored: Array<{ action: QuickActionCommand; score: number }> = []
  for (const action of actions) {
    let total = 0
    let matchedAll = true
    for (const token of tokens) {
      const tokenScore = scoreQuickActionToken(action, token)
      if (tokenScore === 0) {
        matchedAll = false
        break
      }
      total += tokenScore
    }
    if (matchedAll) {
      scored.push({ action, score: total })
    }
  }

  scored.sort((a, b) => b.score - a.score)
  return scored.map(item => item.action)
}

function resolveStorage(storage?: Storage): Storage | null {
  if (storage) return storage
  if (typeof window === 'undefined') return null
  try {
    return window.localStorage
  } catch {
    return null
  }
}

function readPathList(key: string, maxItems: number, storage?: Storage): string[] {
  const target = resolveStorage(storage)
  if (!target) return []
  try {
    const raw = target.getItem(key)
    if (!raw) return []
    const parsed = JSON.parse(raw) as unknown
    if (!Array.isArray(parsed)) return []
    const unique: string[] = []
    for (const item of parsed) {
      if (typeof item !== 'string') continue
      const normalized = normalizeCommandPath(item)
      if (!normalized || normalized === '/' || unique.includes(normalized)) continue
      unique.push(normalized)
      if (unique.length >= maxItems) break
    }
    return unique
  } catch {
    return []
  }
}

function writePathList(key: string, paths: string[], storage?: Storage) {
  const target = resolveStorage(storage)
  if (!target) return
  try {
    target.setItem(key, JSON.stringify(paths))
  } catch {
    // Ignore quota or private-browsing errors
  }
  if (!storage && typeof window !== 'undefined') {
    window.dispatchEvent(new CustomEvent(SHORTCUTS_CHANGED_EVENT))
  }
}

export function readPinnedPaths(storage?: Storage): string[] {
  return readPathList(PINNED_PATHS_STORAGE_KEY, MAX_PINNED_PATHS, storage)
}

export function readRecentPaths(storage?: Storage): string[] {
  return readPathList(RECENT_PATHS_STORAGE_KEY, MAX_RECENT_PATHS, storage)
}

export function togglePinnedPath(path: string, storage?: Storage): string[] {
  const normalized = normalizeCommandPath(path)
  if (!normalized || normalized === '/') return readPinnedPaths(storage)
  const current = readPinnedPaths(storage)
  const next = current.includes(normalized)
    ? current.filter(item => item !== normalized)
    : [normalized, ...current].slice(0, MAX_PINNED_PATHS)
  writePathList(PINNED_PATHS_STORAGE_KEY, next, storage)
  return next
}

export function recordRecentPath(path: string, storage?: Storage): string[] {
  const normalized = normalizeCommandPath(path)
  if (!normalized || normalized === '/') return readRecentPaths(storage)
  const current = readRecentPaths(storage)
  if (current[0] === normalized) return current
  const next = [normalized, ...current.filter(item => item !== normalized)].slice(0, MAX_RECENT_PATHS)
  writePathList(RECENT_PATHS_STORAGE_KEY, next, storage)
  return next
}

export function clearRecentPaths(storage?: Storage): void {
  writePathList(RECENT_PATHS_STORAGE_KEY, [], storage)
}

export function openCommandPalette(initialQuery?: string): void {
  if (typeof window === 'undefined') return
  window.dispatchEvent(
    new CustomEvent<{ query?: string }>(OPEN_COMMAND_PALETTE_EVENT, {
      detail: initialQuery !== undefined ? { query: initialQuery } : undefined,
    }),
  )
}

export function openAppearanceSettings(): void {
  if (typeof window === 'undefined') return
  window.dispatchEvent(new CustomEvent(OPEN_APPEARANCE_SETTINGS_EVENT))
}

export function toggleWorkspaceTheme(): void {
  if (typeof window === 'undefined') return
  window.dispatchEvent(new CustomEvent(TOGGLE_THEME_EVENT))
}

export function isApplePlatform(): boolean {
  if (typeof navigator === 'undefined') return false
  return /Mac|iPhone|iPad|iPod/i.test(navigator.platform || navigator.userAgent)
}

export function useWorkspaceShortcuts() {
  const [pinnedPaths, setPinnedPaths] = useState<string[]>(() => readPinnedPaths())
  const [recentPaths, setRecentPaths] = useState<string[]>(() => readRecentPaths())

  useEffect(() => {
    const sync = () => {
      setPinnedPaths(readPinnedPaths())
      setRecentPaths(readRecentPaths())
    }
    const handleStorage = (event: StorageEvent) => {
      if (
        event.key === PINNED_PATHS_STORAGE_KEY
        || event.key === RECENT_PATHS_STORAGE_KEY
        || event.key === null
      ) {
        sync()
      }
    }
    window.addEventListener(SHORTCUTS_CHANGED_EVENT, sync)
    window.addEventListener('storage', handleStorage)
    return () => {
      window.removeEventListener(SHORTCUTS_CHANGED_EVENT, sync)
      window.removeEventListener('storage', handleStorage)
    }
  }, [])

  const togglePin = useCallback((path: string) => {
    setPinnedPaths(togglePinnedPath(path))
  }, [])

  const clearRecent = useCallback(() => {
    clearRecentPaths()
    setRecentPaths([])
  }, [])

  const isPinned = useCallback(
    (path: string) => pinnedPaths.includes(normalizeCommandPath(path)),
    [pinnedPaths],
  )

  return {
    pinnedPaths,
    recentPaths,
    togglePin,
    clearRecent,
    isPinned,
  }
}
