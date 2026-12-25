import { useCallback, useEffect, useState, type ReactNode } from 'react'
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

export const PINNED_PATHS_STORAGE_KEY = 'vllm_dashboard_pinned_paths_v1'
export const RECENT_PATHS_STORAGE_KEY = 'vllm_dashboard_recent_paths_v1'
export const SHORTCUTS_CHANGED_EVENT = 'vllm-dashboard:shortcuts-changed'
export const OPEN_COMMAND_PALETTE_EVENT = 'vllm-dashboard:open-command-palette'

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

// Static navigable detail routes declared in navigation.tsx (excluding dynamic-param routes like /github-activity).
const STATIC_DETAIL_ROUTES = new Set<string>([
  '/admin/ci-board-config',
  '/admin/model-board-config',
  '/admin/project-board-config',
  '/admin/resource-dashboard-config',
])

const ROUTE_KEYWORDS: Record<string, readonly string[]> = {
  '/': ['home', 'dashboard', 'workspace', '首页', '工作台', '总览'],
  '/project': ['project', 'github', 'commit', 'activity', 'repo', '项目', '动态', '提交'],
  '/pr-pipeline': ['pr', 'pull request', 'pipeline', 'merge', 'kanban', '评审', '合入', '流水线'],
  '/ci/config': ['ci', 'config', 'rule', 'workflow', '配置', '规则', '关注'],
  '/ci/daily-report': ['ci', 'report', 'daily', 'summary', '综合报告', '日报'],
  '/ci/nightly-cases': ['ci', 'nightly', 'cases', 'test', '夜间', '用例'],
  '/ci/workflow-status': ['ci', 'workflow', 'status', 'run', 'actions', '状态', '运行', '分支'],
  '/ci/daily-failure': ['ci', 'failure', 'daily', 'tracking', 'error', '失败', '追踪', '排查'],
  '/ci/agent-evaluation': ['ci', 'agent', 'ai', 'evaluation', '评价', '评估'],
  '/runners': ['runner', 'runners', 'machine', 'node', 'npu', 'host', '机器', '节点', '执行器'],
  '/workflow-actions/commands': ['actions', 'command', 'trigger', 'dispatch', '命令', '触发'],
  '/workflow-actions/logs': ['actions', 'log', 'audit', 'history', '操作日志', '记录'],
  '/image-build': ['image', 'docker', 'build', 'container', '镜像', '构建'],
  '/image-build-monitor': ['image', 'monitor', 'docker', '镜像', '监控'],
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
  '/user-stats': ['user', 'stats', 'analytics', 'dau', '用户', '统计'],
  '/admin': ['admin', 'system', 'config', 'settings', '系统', '配置', '管理'],
  '/admin/ci-board-config': ['admin', 'ci', 'config', '看板配置'],
  '/admin/model-board-config': ['admin', 'model', 'config', '模型看板配置'],
  '/admin/project-board-config': ['admin', 'project', 'config', '项目看板配置'],
  '/admin/resource-dashboard-config': ['admin', 'resource', 'config', '资源看板配置'],
  '/admin/github-operations': ['admin', 'github', 'operations', 'audit', '操作记录'],
  '/admin/notifications': ['admin', 'notification', 'smtp', 'email', 'feishu', 'dingtalk', '通知', '邮件'],
  '/admin/daily-report': ['admin', 'daily', 'report', 'email', '每日运行报告', '日报'],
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

      if (item.details) {
        for (const [detailPath, detailTitle] of Object.entries(item.details)) {
          const normalizedDetail = normalizeCommandPath(detailPath)
          if (!STATIC_DETAIL_ROUTES.has(normalizedDetail)) continue
          const detailTrail = [...nextTrail, detailTitle]
          const baseKeywords = ROUTE_KEYWORDS[normalizedDetail] ?? []
          pushEntry({
            path: normalizedDetail,
            title: detailTitle,
            sectionKey: activeSection.key,
            sectionName: activeSection.name,
            groupName: name || group?.name,
            trail: detailTrail,
            icon: item.icon ?? group?.icon ?? activeSection.icon,
            keywords: Array.from(new Set([...baseKeywords, ...detailTrail, normalizedDetail])),
          })
        }
      }
    }
  }

  visit(items)
  return entries
}

export function parseEntityShortcut(rawQuery: string): EntityShortcut | null {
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
