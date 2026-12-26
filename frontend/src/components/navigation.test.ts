import { describe, expect, it } from 'vitest'
import {
  filterNavigationItems,
  getDrawerItems,
  getFirstLeafPath,
  getNavigation,
  getPageContext,
  getSectionMenu,
  type NavItem,
} from './navigation'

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

  it('drops empty parent groups when all children are filtered out by role', () => {
    const sample: NavItem[] = [
      {
        key: 'only-super-group',
        name: '仅超管分组',
        children: [
          { path: '/secret-a', name: 'A', access: 'super_admin' },
          { path: '/secret-b', name: 'B', access: 'super_admin' },
        ],
      },
      { path: '/public', name: '公开页' },
    ]

    expect(filterNavigationItems(sample, 'user').map(item => item.key)).toEqual(['/public'])
    expect(filterNavigationItems(sample, 'admin').map(item => item.key)).toEqual(['/public'])
    expect(filterNavigationItems(sample, 'super_admin').map(item => item.key)).toEqual([
      'only-super-group',
      '/public',
    ])
  })

  it.each([
    ['/', '/', '/', [], '运营总览', false],
    ['/ci/config/rules/3/edit', '/ci/config', 'delivery', ['/ci'], '配置', false],
    ['/ci/runs/51689768091', '/ci/workflow-status', 'delivery', ['/ci'], 'Workflow 运行详情', true],
    ['/ci/jobs/98765432', '/ci/workflow-status', 'delivery', ['/ci'], 'Job 详情', true],
    ['/ci/jobs/Nightly-A3/test-qwen', '/ci/workflow-status', 'delivery', ['/ci'], 'Job 详情', true],
    ['/github-activity/vllm-ascend', '/project', 'delivery', [], '项目动态', true],
    ['/runners', '/runners', 'delivery', [], 'Runner 管理', false],
    ['/image-build-monitor', '/image-build-monitor', 'delivery', ['images'], '定时监控', false],
    ['/models', '/models', 'quality', [], '模型验证', false],
    ['/resources', '/resources', 'operations', [], '算力资源', false],
    ['/admin/users', '/admin/users', 'management', ['admin-iam'], '用户管理', false],
    ['/admin/users/permissions', '/admin/users/permissions', 'management', ['admin-iam'], '权限与授权', false],
    ['/admin/users/stats', '/admin/users/stats', 'management', ['admin-iam'], '使用统计', false],
    ['/admin/project-board-config', '/admin/project-board-config', 'management', ['admin-boards'], '项目看板配置', false],
    ['/admin/ci-board-config', '/admin/ci-board-config', 'management', ['admin-boards'], 'CI 看板配置', false],
    ['/admin/model-board-config', '/admin/model-board-config', 'management', ['admin-boards'], '模型看板配置', false],
    ['/admin/resource-dashboard-config', '/admin/resource-dashboard-config', 'management', ['admin-boards'], '资源看板配置', false],
    ['/admin/system', '/admin/system', 'management', [], '系统配置', false],
    ['/admin/notifications', '/admin/notifications', 'management', [], '通知服务', false],
    ['/admin/daily-report', '/admin/daily-report', 'management', [], '运行日报推送', false],
    ['/admin/github-operations', '/admin/github-operations', 'management', [], 'GitHub 操作记录', false],
    ['/daily-pipeline/processing-progress', '/daily-pipeline/issue-tracking', 'delivery', ['/daily-pipeline'], '处理进展', true],
    ['/workflow-actions/commands/new', '/workflow-actions/commands', 'delivery', ['/workflow-actions'], '命令触发', false],
  ] as const)(
    'resolves %s to its owning menu, top section, and detail breadcrumb flag',
    (path, key, sectionKey, parents, title, isDetail) => {
      const page = getPageContext(getNavigation('super_admin'), path)
      expect(page).toMatchObject({ key, sectionKey, parents, isDetail })
      expect(page.titles[page.titles.length - 1]).toBe(title)
    },
  )

  it('splits top sections cleanly and resolves super_admin vs admin management landing paths', () => {
    const superItems = getNavigation('super_admin')
    expect(getSectionMenu(superItems, '/')).toEqual([])
    expect(getSectionMenu(superItems, 'quality').map(item => item.key)).toEqual([
      '/test-board', '/models', '/upstream-test', '/issue-board', '/code-metrics',
    ])
    expect(getSectionMenu(superItems, 'management').map(item => item.key)).toEqual([
      'admin-iam',
      'admin-boards',
      '/admin/system',
      '/admin/notifications',
      '/admin/daily-report',
      '/admin/github-operations',
    ])
    expect(superItems.map(item => [item.key, getFirstLeafPath(item)])).toEqual([
      ['/', '/'],
      ['delivery', '/project'],
      ['quality', '/test-board'],
      ['operations', '/resources'],
      ['management', '/admin/users'],
    ])

    const adminItems = getNavigation('admin')
    const adminManagementMenu = getSectionMenu(adminItems, 'management')
    expect(adminManagementMenu.map(item => item.key)).toEqual([
      'admin-iam',
      'admin-boards',
      '/admin/notifications',
      '/admin/daily-report',
      '/admin/github-operations',
    ])
    const adminIam = adminManagementMenu.find(item => item.key === 'admin-iam')
    expect(adminIam?.children?.map(item => item.key)).toEqual([
      '/admin/users/permissions',
      '/admin/users/stats',
    ])
    const managementSection = adminItems.find(item => item.key === 'management')!
    expect(getFirstLeafPath(managementSection)).toBe('/admin/users/permissions')
  })
})
