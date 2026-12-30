import { matchPath } from 'react-router-dom'
import menuPermissions from '../permissions.json'
import communityPages from '../communityPages.json'
import { isPRDetailPath } from './prPipelineViews'

export type Can = (code: string) => boolean

export function permissionCheck(codes: unknown, authenticated = false): Can {
  const granted = new Set<string>(Array.isArray(codes) ? codes : [])
  // Session status comes from the current user, never from an assigned grant.
  return code => code === 'session.authenticated' ? authenticated : granted.has(code)
}

const menu = new Map(Object.entries(menuPermissions))
if (import.meta.env.DEV) menu.set('/logs', 'system.logs')

export type CommunityPage = (typeof communityPages)[keyof typeof communityPages]
const summaries = new Map<string, CommunityPage>(Object.entries(communityPages))

// 只在精确匹配的菜单入口替换页面；详情、编辑和完整 API 不继承摘要权限。
export function communityPageFor(path: string, can: Can) {
  const page = summaries.get(path)
  const full = menu.get(path)
  return page && full && !can(full) && can(page.permission) ? page : undefined
}

// 只有已登记的完整路由可继承菜单权限。不能用面包屑或父路径推断权限。
// 详情页没有独立菜单项时直接声明所需权限码。
const permissionRoutes: Array<readonly [pattern: string, permission: string]> = [
  ['/account/settings', 'session.authenticated'],
  ['/github-activity/:project', 'project.read'],
  ['/github-activity/:project/commits/:sha', 'project.read'],
]

const routes: Array<[pattern: string, owner: keyof typeof menuPermissions, ...required: string[]]> = [
  ['/ci/config/rules/new', '/ci/config', 'ci.config.edit', 'ci.config.watch'],
  ['/ci/config/rules/:ruleId/edit', '/ci/config', 'ci.config.edit', 'ci.config.watch'],
  ['/ci/runs/:runId', '/ci/workflow-status'],
  ['/ci/jobs/:jobId', '/ci/workflow-status'],
  ['/ci/jobs/:workflowName/:jobName', '/ci/workflow-status'],
  ['/workflow-actions/commands/new', '/workflow-actions/commands', 'actions.command.edit'],
  ['/workflow-actions/commands/:id/edit', '/workflow-actions/commands', 'actions.command.edit'],
  ['/image-build/collection/runs/:runId', '/image-build'],
  ['/daily-pipeline/cases/new', '/daily-pipeline/cases', 'daily.case.edit'],
  ['/daily-pipeline/cases/:caseId/edit', '/daily-pipeline/cases', 'daily.case.edit'],
  ['/daily-pipeline/issue-tracking/issues/:issueNumber/progress', '/daily-pipeline/issue-tracking'],
  ['/daily-pipeline/issue-tracking/cases/:failureId/progress', '/daily-pipeline/issue-tracking'],
  ['/daily-pipeline/collection/runs/:runId', '/daily-pipeline/collection'],
  ['/release-management/runs/:runId', '/release-management'],
  ['/contributor-board/detail/:login', '/contributor-board'],
  ['/upstream-test/version', '/upstream-test'],
  ['/upstream-test/ci', '/upstream-test'],
  ['/upstream-test/issues', '/upstream-test'],
  ['/upstream-test/landscape', '/upstream-test'],
  ['/upstream-test/feature-review', '/upstream-test', 'upstream.review'],
  ['/models/:id', '/models'],
  ['/daily-pipeline/trigger', '/daily-pipeline/configuration'],
  ['/daily-pipeline/processing-progress', '/daily-pipeline/issue-tracking'],
  ['/user-stats', '/admin/users/stats'],
  ['/admin/smtp-config', '/admin/notifications'],
]

export function canVisit(target: string, can: Can): boolean {
  const path = target.split(/[?#]/)[0].replace(/\/+$/, '') || '/'
  const direct = menu.get(path)
  if (direct) return can(direct) || !!communityPageFor(path, can)
  // PR views are explicit menu entries. Only numeric PR links are details.
  if (isPRDetailPath(path)) return can(menuPermissions['/pr-pipeline'])
  const explicit = permissionRoutes.find(([pattern]) => matchPath(pattern, path))
  if (explicit) return can(explicit[1])
  const rule = routes.find(([pattern]) => matchPath(pattern, path))
  if (!rule) return false
  const [, owner, ...required] = rule
  return can(menuPermissions[owner]) && required.every(can)
}

// 登录即可访问的页面只作为兜底，不抢占已有授权页面的默认入口。
export function preferredLanding(paths: (string | undefined)[]): string | undefined {
  return paths.find(path => path && menu.get(path) !== 'session.authenticated') ?? paths.find(Boolean)
}

export function firstAllowedPage(can: Can, group = ''): string | undefined {
  return preferredLanding([...menu.keys()].filter(path => path.startsWith(group + '/') && canVisit(path, can)))
}
