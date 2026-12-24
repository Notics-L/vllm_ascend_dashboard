import { describe, expect, it } from 'vitest'
import { getDrawerItems, getFirstLeafPath, getNavigation, getPageContext, getSectionMenu } from './navigation'

describe('workspace navigation', () => {
  it('uses the same role-filtered entries in the sidebar and the drawer', () => {
    for (const role of ['user', 'admin', 'super_admin']) {
      const items = getNavigation(role)
      const drawer = getDrawerItems(items)
      expect(drawer.map(item => item?.key)).toEqual(items.map(item => item.key))
      expect(items.some(item => item.key === 'management')).toBe(role !== 'user')
      expect(items.some(item => item.children?.some(child => child.key === '/contributor-board')))
        .toBe(role === 'super_admin')
    }
  })

  it.each([
    ['/ci/config/rules/3/edit', '/ci/config', 'delivery', ['/ci'], '配置', true],
    ['/runners', '/runners', 'delivery', [], 'Runner 管理', false],
    ['/image-build-monitor', '/image-build-monitor', 'delivery', ['images'], '监控', false],
    ['/models', '/models', 'quality', [], '模型验证', false],
    ['/resources', '/resources', 'operations', [], '算力资源', false],
    ['/admin/notifications', '/admin/notifications', 'management', [], '通知服务', false],
    ['/admin/ci-board-config', '/admin', 'management', [], 'CI 看板配置', false],
    ['/daily-pipeline/processing-progress', '/daily-pipeline/issue-tracking', 'delivery', ['/daily-pipeline'], '处理进展', true],
    ['/workflow-actions/commands/new', '/workflow-actions/commands', 'delivery', ['/workflow-actions'], '命令触发', false],
  ] as const)('resolves %s to its owning menu and top section', (path, key, sectionKey, parents, title, wide) => {
    const page = getPageContext(getNavigation('super_admin'), path)
    expect(page).toMatchObject({ key, sectionKey, parents, wide })
    expect(page.titles[page.titles.length - 1]).toBe(title)
  })

  it('splits top sections cleanly and resolves first leaf path for each section', () => {
    const items = getNavigation('super_admin')
    expect(getSectionMenu(items, '/')).toEqual([])
    expect(getSectionMenu(items, 'quality').map(item => item.key)).toEqual([
      '/test-board', '/models', '/upstream-test', '/issue-board', '/code-metrics',
    ])
    expect(items.map(item => [item.key, getFirstLeafPath(item)])).toEqual([
      ['/', '/'],
      ['delivery', '/project'],
      ['quality', '/test-board'],
      ['operations', '/resources'],
      ['management', '/user-stats'],
    ])
  })
})
