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
    ['/ci/config/rules/3/edit', '/ci/config', 'delivery', ['/ci'], '配置'],
    ['/ci/runs/51689768091', '/ci/workflow-status', 'delivery', ['/ci'], 'Workflow 运行详情'],
    ['/ci/jobs/98765432', '/ci/workflow-status', 'delivery', ['/ci'], 'Job 详情'],
    ['/ci/jobs/Nightly-A3/test-qwen', '/ci/workflow-status', 'delivery', ['/ci'], 'Job 详情'],
    ['/runners', '/runners', 'delivery', [], 'Runner 管理'],
    ['/image-build-monitor', '/image-build-monitor', 'delivery', ['images'], '定时监控'],
    ['/models', '/models', 'quality', [], '模型验证'],
    ['/resources', '/resources', 'operations', [], '算力资源'],
    ['/admin/notifications', '/admin/notifications', 'management', [], '通知服务'],
    ['/admin/ci-board-config', '/admin', 'management', [], 'CI 看板配置'],
    ['/daily-pipeline/processing-progress', '/daily-pipeline/issue-tracking', 'delivery', ['/daily-pipeline'], '处理进展'],
    ['/workflow-actions/commands/new', '/workflow-actions/commands', 'delivery', ['/workflow-actions'], '命令触发'],
  ] as const)('resolves %s to its owning menu and top section', (path, key, sectionKey, parents, title) => {
    const page = getPageContext(getNavigation('super_admin'), path)
    expect(page).toMatchObject({ key, sectionKey, parents })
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
