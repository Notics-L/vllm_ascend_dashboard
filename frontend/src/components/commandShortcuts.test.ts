import { describe, expect, it } from 'vitest'
import { getNavigation } from './navigation'
import {
  MAX_PINNED_PATHS,
  MAX_RECENT_PATHS,
  clearRecentPaths,
  filterCommandItems,
  flattenNavigationCommands,
  parseEntityShortcut,
  readPinnedPaths,
  readRecentPaths,
  recordRecentPath,
  togglePinnedPath,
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
  it('flattens role-filtered navigation leaves and static detail pages without dynamic routes', () => {
    const userEntries = flattenNavigationCommands(getNavigation('user'))
    const adminEntries = flattenNavigationCommands(getNavigation('admin'))
    const superEntries = flattenNavigationCommands(getNavigation('super_admin'))

    expect(userEntries.some(item => item.path === '/ci/workflow-status')).toBe(true)
    expect(userEntries.some(item => item.path === '/runners')).toBe(true)
    expect(userEntries.some(item => item.path === '/daily-pipeline/processing-progress')).toBe(false)
    expect(userEntries.some(item => item.path === '/ci/runs')).toBe(false)
    expect(userEntries.some(item => item.path === '/ci/jobs')).toBe(false)
    expect(userEntries.some(item => item.path === '/github-activity')).toBe(false)
    expect(userEntries.some(item => item.path === '/admin')).toBe(false)

    expect(adminEntries.some(item => item.path === '/admin')).toBe(true)
    expect(adminEntries.some(item => item.path === '/admin/ci-board-config')).toBe(true)
    expect(adminEntries.some(item => item.path === '/contributor-board')).toBe(false)

    expect(superEntries.some(item => item.path === '/contributor-board')).toBe(true)
  })

  it('matches Chinese labels, English aliases, and multi-token queries', () => {
    const entries = flattenNavigationCommands(getNavigation('super_admin'))

    expect(filterCommandItems(entries, 'runner')[0]?.path).toBe('/runners')
    expect(filterCommandItems(entries, 'smtp').some(item => item.path === '/admin/notifications')).toBe(true)
    expect(filterCommandItems(entries, 'ci 失败')[0]?.path).toBe('/ci/daily-failure')
    expect(filterCommandItems(entries, 'npu 算力').some(item => item.path === '/resources')).toBe(true)
    expect(filterCommandItems(entries, '不存在的神秘功能')).toEqual([])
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
})
