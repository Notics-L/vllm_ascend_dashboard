import { describe, expect, it } from 'vitest'
import { getNavigation, getSectionTarget } from '../components/navigation'
import { flattenNavigationCommands } from '../components/commandShortcuts'
import menu from '../permissions.json'
import communityPages from '../communityPages.json'
import { canVisit, communityPageFor, firstAllowedPage, permissionCheck } from './routeAccess'

describe('workspace authorization', () => {
  it('keeps each community grant scoped to its menu, giving complete access precedence', () => {
    for (const [path, page] of Object.entries(communityPages)) {
      const can = permissionCheck([page.permission])
      expect(flattenNavigationCommands(getNavigation(can)).map(entry => entry.path)).toEqual([path])
      expect(firstAllowedPage(can)).toBe(path)
      expect(communityPageFor(path, can)).toEqual(page)
      expect(communityPageFor(path, permissionCheck([page.permission, menu[path as keyof typeof menu]]))).toBeUndefined()
    }
  })
  it('grants exactly the catalog pages for each permission, including shared views', () => {
    const entries = flattenNavigationCommands(getNavigation(() => true))
    expect(menu['/image-build-overview']).toBe('image.monitor.read')
    expect(menu['/image-build-monitor']).toBe('image.monitor.read')
    expect(menu['/image-build']).toBe('image.build.read')
    const shared: Record<string, string[]> = {
      'image.monitor.read': ['/image-build-overview', '/image-build-monitor'],
      'pr.read': ['/pr-pipeline', '/pr-pipeline/kanban', '/pr-pipeline/list', '/pr-pipeline/metrics', '/pr-pipeline/contributors'],
    }
    const primary = new Map<string, string>()
    for (const [path, code] of Object.entries(menu)) if (!primary.has(code)) primary.set(code, path)
    expect(entries.filter(entry => entry.path !== '/logs').map(entry => entry.path)).toEqual(
      [...primary].flatMap(([code, path]) => shared[code] ?? [path]),
    )
    for (const [path, code] of Object.entries(menu)) {
      const can = path === '/main2main/bugfix' ? permissionCheck([], true) : permissionCheck([code])
      const landing = primary.get(code)
      expect(flattenNavigationCommands(getNavigation(can)).map(entry => entry.path)).toEqual(shared[code] ?? [path])
      expect(firstAllowedPage(can)).toBe(landing)
      expect(canVisit(path, can)).toBe(true)
      expect(canVisit(path, permissionCheck([]))).toBe(false)
    }
  })

  it('limits the PR summary to the original URL and rejects unregistered views', () => {
    const summary = permissionCheck(['pr.summary'])
    expect(canVisit('/pr-pipeline', summary)).toBe(true)
    for (const suffix of ['kanban', 'list', 'metrics', 'contributors', '42']) {
      expect(canVisit('/pr-pipeline/' + suffix, summary)).toBe(false)
    }
    expect(canVisit('/pr-pipeline/unknown', permissionCheck(['pr.read']))).toBe(false)
    expect(canVisit('/pr-pipeline/42/extra', () => true)).toBe(false)
  })

  it('never substitutes role names, missing grants or path prefixes for explicit permissions', () => {
    for (const invalid of [undefined, [], 'home.read', { role: 'super_admin' }, ['super_admin', '*']]) {
      const can = permissionCheck(invalid)
      expect(firstAllowedPage(can)).toBeUndefined()
      expect(getNavigation(can)).toEqual([])
    }
    expect(canVisit('/admin/users/permissions', permissionCheck(['iam.user.read']))).toBe(false)
    expect(canVisit('/ci/config/rules/new/other', () => true)).toBe(false)
    expect(canVisit('/unregistered', () => true)).toBe(false)
    expect(canVisit('/logs', permissionCheck(['system.read']))).toBe(false)
    expect(canVisit('/logs', permissionCheck(['system.logs']))).toBe(import.meta.env.DEV)
  })

  it('finds only permitted group destinations, including sparse assignments', () => {
    const can = permissionCheck(['usage.read', 'actions.log.read', 'ci.failure.read'])
    expect(firstAllowedPage(can, '/admin')).toBe('/admin/users/stats')
    expect(firstAllowedPage(can, '/ci')).toBe('/ci/daily-failure')
    expect(firstAllowedPage(can, '/workflow-actions')).toBe('/workflow-actions/logs')
    expect(firstAllowedPage(can, '/daily-pipeline')).toBeUndefined()
    expect(firstAllowedPage(can, '/main2main')).toBeUndefined()
    expect(firstAllowedPage(permissionCheck(['main2main.read']), '/main2main')).toBe('/main2main/upgrades')
  })

  it('opens Bugfix for active sessions without granting Main2Main upgrades or other pages', () => {
    const bugfix = permissionCheck([], true)
    expect(firstAllowedPage(bugfix)).toBe('/main2main/bugfix')
    expect(firstAllowedPage(bugfix, '/main2main')).toBe('/main2main/bugfix')
    expect(canVisit('/main2main/bugfix', bugfix)).toBe(true)
    expect(canVisit('/main2main/upgrades', bugfix)).toBe(false)
    expect(flattenNavigationCommands(getNavigation(bugfix)).map(entry => entry.path)).toEqual(['/main2main/bugfix'])
    expect(canVisit('/main2main/bugfix/other', bugfix)).toBe(false)
    expect(canVisit('/main2main/bugfix', permissionCheck(['session.authenticated']))).toBe(false)
    const member = permissionCheck(['main2main.read'], true)
    expect(firstAllowedPage(member, '/main2main')).toBe('/main2main/upgrades')
    expect(canVisit('/main2main/bugfix?q=123', member)).toBe(true)
  })

  it('allows /account/settings for all authenticated sessions without altering landing navigation', () => {
    const basicUser = permissionCheck([], true)
    expect(canVisit('/account/settings', basicUser)).toBe(true)
    expect(canVisit('/account/settings?tab=security', basicUser)).toBe(true)
    expect(canVisit('/account/settings/', basicUser)).toBe(true)
    expect(canVisit('/account/settings', permissionCheck([], false))).toBe(false)
    expect(canVisit('/account/settings', permissionCheck(['session.authenticated'], false))).toBe(false)
    expect(firstAllowedPage(basicUser)).toBe('/main2main/bugfix')
  })

  it.each([
    ['model.read', '/models', '/main2main/bugfix'],
    ['release.read', '/release-management', '/release-management'],
    ['contributor.summary', '/contributor-board', '/contributor-board'],
  ])('preserves the home and delivery defaults for %s while honoring history', (grant, home, target) => {
    const can = permissionCheck([grant], true)
    const delivery = getNavigation(can).find(section => section.key === 'delivery')!
    expect(firstAllowedPage(can)).toBe(home)
    expect(getSectionTarget(delivery, can)).toBe(target)
    const remembered = '/main2main/bugfix?q=123'
    expect(getSectionTarget(delivery, can, remembered)).toBe(remembered)
  })

  it.each([
    ['/github-activity/vllm', 'project'],
    ['/github-activity/ascend/commits/7f22', 'project'],
    ['/main2main/upgrades?type=commit', 'main2main'],
    ['/main2main/upgrades?type=tag', 'main2main'],
    ['/pr-pipeline/3', 'pr'],
    ['/ci/runs/42?view=summary#logs', 'ci.workflow'],
    ['/ci/jobs/123', 'ci.workflow'],
    ['/ci/jobs/name/case/', 'ci.workflow'],
    ['/image-build/collection/runs/2', 'image.build'],
    ['/daily-pipeline/issue-tracking/issues/12/progress', 'daily.issue'],
    ['/daily-pipeline/issue-tracking/cases/12/progress', 'daily.issue'],
    ['/daily-pipeline/collection/runs/31', 'daily.collection'],
    ['/release-management/runs/49', 'release'],
    ['/contributor-board/detail/a', 'contributor'],
    ['/upstream-test/version', 'upstream'],
    ['/upstream-test/ci', 'upstream'],
    ['/upstream-test/issues', 'upstream'],
    ['/upstream-test/landscape', 'upstream'],
    ['/models/8', 'model'],
    ['/user-stats', 'usage'],
    ['/admin/smtp-config', 'notify'],
    ['/daily-pipeline/trigger', 'daily.config'],
    ['/daily-pipeline/processing-progress', 'daily.issue'],
  ])('checks the exact owner for %s', (path, key) => {
    expect(canVisit(path, permissionCheck([key + '.read']))).toBe(true)
    expect(canVisit(path, code => code !== key + '.read')).toBe(false)
  })

  it.each([
    ['/ci/config/rules/new', ['ci.config.read', 'ci.config.edit', 'ci.config.watch']],
    ['/ci/config/rules/12/edit', ['ci.config.read', 'ci.config.edit', 'ci.config.watch']],
    ['/upstream-test/feature-review', ['upstream.read', 'upstream.review']],
  ] as const)('protects action route %s even when entered directly', (path, grants) => {
    expect(canVisit(path, permissionCheck(grants))).toBe(true)
    for (const code of grants) {
      expect(canVisit(path, permissionCheck(grants.filter(item => item !== code)))).toBe(false)
    }
  })

  it.each([
    ['/workflow-actions/commands/new', 'actions.command'],
    ['/workflow-actions/commands/3/edit', 'actions.command'],
    ['/daily-pipeline/cases/new', 'daily.case'],
    ['/daily-pipeline/cases/3/edit', 'daily.case'],
  ])('requires both grants before mounting %s', (path, key) => {
    expect(canVisit(path, permissionCheck([key + '.read']))).toBe(false)
    expect(canVisit(path, permissionCheck([key + '.edit']))).toBe(false)
    expect(canVisit(path, permissionCheck([key + '.read', key + '.edit']))).toBe(true)
  })
})
