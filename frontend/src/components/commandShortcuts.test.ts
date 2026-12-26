import { describe, expect, it, vi } from 'vitest'
import { getNavigation } from './navigation'
import {
  MAX_PINNED_PATHS,
  MAX_RECENT_PATHS,
  OPEN_APPEARANCE_SETTINGS_EVENT,
  TOGGLE_THEME_EVENT,
  buildQuickActions,
  clearRecentPaths,
  filterCommandItems,
  filterQuickActions,
  flattenNavigationCommands,
  openAppearanceSettings,
  parseEntityShortcut,
  readPinnedPaths,
  readRecentPaths,
  recordRecentPath,
  togglePinnedPath,
  toggleWorkspaceTheme,
} from './commandShortcuts'

function createMemoryStorage(): Storage {
  const store = new Map<string, string>()
  return {
    get length() {
      return store.size
    },
    clear: () => store.clear(),
    getItem: (key: string) => store.get(key) ?? null,
    key: (index: number) => Array.from(store.keys())[index] ?? null,
    removeItem: (key: string) => {
      store.delete(key)
    },
    setItem: (key: string, value: string) => {
      store.set(key, value)
    },
  }
}

describe('commandPalette helpers', () => {
  it('flattens role-filtered navigation leaves without dynamic detail routes or duplicates', () => {
    const userEntries = flattenNavigationCommands(getNavigation('user'))
    const adminEntries = flattenNavigationCommands(getNavigation('admin'))
    const superEntries = flattenNavigationCommands(getNavigation('super_admin'))

    expect(userEntries.some(item => item.path === '/ci/workflow-status')).toBe(true)
    expect(userEntries.some(item => item.path === '/runners')).toBe(true)
    expect(userEntries.some(item => item.path === '/daily-pipeline/processing-progress')).toBe(false)
    expect(userEntries.some(item => item.path === '/ci/runs')).toBe(false)
    expect(userEntries.some(item => item.path === '/ci/jobs')).toBe(false)
    expect(userEntries.some(item => item.path === '/github-activity')).toBe(false)
    expect(userEntries.some(item => item.path.startsWith('/admin'))).toBe(false)

    expect(adminEntries.some(item => item.path === '/admin/users')).toBe(false)
    expect(adminEntries.some(item => item.path === '/admin/system')).toBe(false)
    expect(adminEntries.some(item => item.path === '/admin/users/permissions')).toBe(true)
    expect(adminEntries.some(item => item.path === '/admin/users/stats')).toBe(true)
    expect(adminEntries.some(item => item.path === '/admin/project-board-config')).toBe(true)
    expect(adminEntries.some(item => item.path === '/admin/ci-board-config')).toBe(true)
    expect(adminEntries.some(item => item.path === '/admin/model-board-config')).toBe(true)
    expect(adminEntries.some(item => item.path === '/admin/resource-dashboard-config')).toBe(true)
    expect(adminEntries.some(item => item.path === '/contributor-board')).toBe(false)

    expect(superEntries.some(item => item.path === '/admin/users')).toBe(true)
    expect(superEntries.some(item => item.path === '/admin/system')).toBe(true)
    expect(superEntries.some(item => item.path === '/contributor-board')).toBe(true)
    expect(new Set(superEntries.map(item => item.path)).size).toBe(superEntries.length)
  })

  it('matches Chinese labels, English aliases, IAM shortcuts, and multi-token queries', () => {
    const entries = flattenNavigationCommands(getNavigation('super_admin'))

    expect(filterCommandItems(entries, 'runner')[0]?.path).toBe('/runners')
    expect(filterCommandItems(entries, 'smtp').some(item => item.path === '/admin/notifications')).toBe(true)
    expect(filterCommandItems(entries, 'ci 失败')[0]?.path).toBe('/ci/daily-failure')
    expect(filterCommandItems(entries, 'npu 算力').some(item => item.path === '/resources')).toBe(true)
    expect(filterCommandItems(entries, 'overview')[0]?.path).toBe('/')
    expect(filterCommandItems(entries, '运营总览')[0]?.path).toBe('/')
    expect(filterCommandItems(entries, '用户管理')[0]?.path).toBe('/admin/users')
    expect(filterCommandItems(entries, 'iam')[0]?.path).toBe('/admin/users')
    expect(filterCommandItems(entries, 'member').some(item => item.path === '/admin/users')).toBe(true)
    expect(filterCommandItems(entries, '账号').some(item => item.path === '/admin/users')).toBe(true)
    expect(filterCommandItems(entries, '权限与授权')[0]?.path).toBe('/admin/users/permissions')
    expect(filterCommandItems(entries, '使用统计')[0]?.path).toBe('/admin/users/stats')
    expect(filterCommandItems(entries, '系统配置')[0]?.path).toBe('/admin/system')
    expect(filterCommandItems(entries, '运行日报推送')[0]?.path).toBe('/admin/daily-report')
    expect(filterCommandItems(entries, '不存在的神秘功能')).toEqual([])
  })

  it('builds and filters Quick Actions for theme, appearance, AI diagnosis, and home views', () => {
    const lightOverviewActions = buildQuickActions({ navTheme: 'light', isShortcutsHome: false })
    const darkShortcutsActions = buildQuickActions({ navTheme: 'realDark', isShortcutsHome: true })

    expect(lightOverviewActions.map(a => a.id)).toEqual([
      'toggle-theme',
      'open-appearance',
      'jump-ai-diagnosis',
      'switch-home-view',
    ])
    expect(lightOverviewActions[0]?.title).toContain('暗黑')
    expect(lightOverviewActions[2]?.preloadPath).toBe('/issue-diagnosis')
    expect(lightOverviewActions[3]?.targetPath).toBe('/?view=shortcuts')
    expect(lightOverviewActions[3]?.preloadPath).toBe('/')

    expect(darkShortcutsActions[0]?.title).toContain('亮色')
    expect(darkShortcutsActions[3]?.targetPath).toBe('/')
    expect(darkShortcutsActions[3]?.title).toContain('运营总览')

    expect(filterQuickActions(lightOverviewActions, '暗色')[0]?.id).toBe('toggle-theme')
    expect(filterQuickActions(lightOverviewActions, 'dark')[0]?.id).toBe('toggle-theme')
    expect(filterQuickActions(lightOverviewActions, '主题').some(a => a.id === 'toggle-theme')).toBe(true)
    expect(filterQuickActions(lightOverviewActions, '外观')[0]?.id).toBe('open-appearance')
    expect(filterQuickActions(lightOverviewActions, 'appearance')[0]?.id).toBe('open-appearance')
    expect(filterQuickActions(lightOverviewActions, '诊断')[0]?.id).toBe('jump-ai-diagnosis')
    expect(filterQuickActions(lightOverviewActions, 'ai')[0]?.id).toBe('jump-ai-diagnosis')
    expect(filterQuickActions(lightOverviewActions, '快捷工作台')[0]?.id).toBe('switch-home-view')
    expect(filterQuickActions(lightOverviewActions, 'shortcuts')[0]?.id).toBe('switch-home-view')
    expect(filterQuickActions(darkShortcutsActions, '运营总览')[0]?.id).toBe('switch-home-view')
    expect(filterQuickActions(darkShortcutsActions, 'overview')[0]?.id).toBe('switch-home-view')
    expect(filterQuickActions(lightOverviewActions, '不存在的快捷操作')).toEqual([])
  })

  it('parses PR, CI run, job, and model quick-jump shortcuts', () => {
    expect(parseEntityShortcut('#584')).toMatchObject({
      path: '/pr-pipeline/584',
      badge: 'PR',
    })
    expect(parseEntityShortcut('pr 1024')).toMatchObject({
      path: '/pr-pipeline/1024',
      badge: 'PR',
    })
    expect(parseEntityShortcut('584')).toMatchObject({
      path: '/pr-pipeline/584',
      badge: 'PR',
    })
    expect(parseEntityShortcut('run 51689768091')).toMatchObject({
      path: '/ci/runs/51689768091',
      badge: 'Run',
    })
    expect(parseEntityShortcut('51689768091')).toMatchObject({
      path: '/ci/runs/51689768091',
      badge: 'Run',
    })
    expect(parseEntityShortcut('job 98765432')).toMatchObject({
      path: '/ci/jobs/98765432',
      badge: 'Job',
    })
    expect(parseEntityShortcut('model 42')).toMatchObject({
      path: '/models/42',
      badge: 'Model',
    })
    expect(parseEntityShortcut('models')).toBeNull()
  })

  it('persists pinned and recent paths with deduplication and bounds', () => {
    const storage = createMemoryStorage()

    expect(togglePinnedPath('/', storage)).toEqual([])
    expect(togglePinnedPath('/models/', storage)).toEqual(['/models'])
    expect(togglePinnedPath('/pr-pipeline', storage)).toEqual(['/pr-pipeline', '/models'])
    expect(togglePinnedPath('/models', storage)).toEqual(['/pr-pipeline'])

    for (let i = 1; i <= MAX_PINNED_PATHS + 3; i += 1) {
      togglePinnedPath(`/item-${i}`, storage)
    }
    expect(readPinnedPaths(storage).length).toBe(MAX_PINNED_PATHS)

    recordRecentPath('/', storage)
    expect(readRecentPaths(storage)).toEqual([])

    recordRecentPath('/models', storage)
    recordRecentPath('/runners/', storage)
    recordRecentPath('/models', storage)
    expect(readRecentPaths(storage)).toEqual(['/models', '/runners'])

    for (let i = 1; i <= MAX_RECENT_PATHS + 3; i += 1) {
      recordRecentPath(`/recent-${i}`, storage)
    }
    expect(readRecentPaths(storage).length).toBe(MAX_RECENT_PATHS)

    clearRecentPaths(storage)
    expect(readRecentPaths(storage)).toEqual([])
  })

  it('dispatches appearance drawer and theme toggle CustomEvents safely', () => {
    // No-op without throwing when window is unavailable (SSR / Node).
    expect(() => openAppearanceSettings()).not.toThrow()
    expect(() => toggleWorkspaceTheme()).not.toThrow()

    const mockWindow = new EventTarget()
    let appearanceOpened = 0
    let themeToggled = 0
    mockWindow.addEventListener(OPEN_APPEARANCE_SETTINGS_EVENT, () => {
      appearanceOpened += 1
    })
    mockWindow.addEventListener(TOGGLE_THEME_EVENT, () => {
      themeToggled += 1
    })

    vi.stubGlobal('window', mockWindow)
    try {
      openAppearanceSettings()
      toggleWorkspaceTheme()
      expect(appearanceOpened).toBe(1)
      expect(themeToggled).toBe(1)
    } finally {
      vi.unstubAllGlobals()
    }
  })
})
