import menuPermissions from '../../permissions.json'
import communityPages from '../../communityPages.json'
import type { Permission } from '../../services/iam'
import { flattenNavigationCommands } from '../commandShortcuts'
import { getNavigation, getPageContext } from '../navigation'

const navigation = getNavigation(() => true)
// The catalog sets landing priority. Display shared grants in sidebar order instead.
const displayOrder = new Map(flattenNavigationCommands(navigation).map(({ path }, index) => [path, index]))
const routes = Object.entries(menuPermissions).map(([path, full]) => {
  const { sectionKey, sectionName, titles } = getPageContext(navigation, path)
  const summary = communityPages[path as keyof typeof communityPages]?.permission
  return {
    path, full, summary, sectionKey, sectionName,
    label: titles.length > 1 ? titles.slice(1).join(' / ') : sectionName,
  }
}).sort((a, b) => (displayOrder.get(a.path) ?? displayOrder.size) - (displayOrder.get(b.path) ?? displayOrder.size))

export interface PermissionPage {
  path: string
  paths: string[]
  sectionKey: string
  sectionName: string
  label: string
  full?: string
  summary?: string
  items: Permission[]
}

// Resolve features before filtering: a role may see only the summary of a page.
export function groupPermissions(catalog: Permission[]): PermissionPage[] {
  const byCode = new Map(catalog.map(item => [item.code, item]))
  const features = new Map<string, Permission[]>()
  for (const item of catalog) {
    if (item.level === 'N') continue
    const entries = features.get(item.feature) ?? []
    entries.push(item)
    features.set(item.feature, entries)
  }
  const result: PermissionPage[] = []
  for (const route of routes) {
    const feature = byCode.get(route.full)?.feature ?? byCode.get(route.summary)?.feature
    if (!feature) continue
    const items = features.get(feature)
    if (!items) continue
    // A shared menu grant must be selectable only once, but name every affected page.
    const linked = routes.filter(other => other.full === route.full)
    const prefix = route.label.slice(0, route.label.lastIndexOf(' / ') + 3)
    const compact = linked.length > 2 && route.label.includes(' / ') && linked.every(entry => entry.label.startsWith(prefix))
    result.push({
      ...route, items, paths: linked.map(entry => entry.path),
      label: linked.map((entry, i) => compact && i > 0 ? entry.label.slice(prefix.length) : entry.label).join('、'),
    })
    features.delete(feature)
  }
  // A newly registered feature must remain visible even without a menu route.
  for (const [label, items] of features) {
    result.push({ path: 'other:' + label, paths: [], label, sectionKey: 'other', sectionName: '其他功能', items })
  }
  return result
}

export function pageAccess(page: PermissionPage, selected: Set<string>) {
  if (page.full && selected.has(page.full)) return page.summary ? '完整查看' : '已开放'
  if (page.summary && selected.has(page.summary)) return '社区只读'
  return null
}

export function moduleCoverage(pages: PermissionPage[], selected: Set<string>) {
  const sections = new Map<string, { name: string; count: number }>()
  for (const page of pages) {
    if (!pageAccess(page, selected)) continue
    const section = sections.get(page.sectionKey) ?? { name: page.sectionName, count: 0 }
    section.count += page.full && selected.has(page.full) ? page.paths.length : 1
    sections.set(page.sectionKey, section)
  }
  return sections
}

// Presentation only. Delegation levels do not describe whether an action writes data.
const categories = [
  ['专项查看', 'merge_history model_view debug log report trace sample schedule_view preview internal notify_view subscriptions source commands security detail jobs commits action_policy audit logs'],
  ['编辑与分派', 'claim assign update matrix edit update_all batch_update rate handle recipients link close process complete external_write baseline maintain apply exempt subscribe annotate report_edit commands_edit save create approve'],
  ['执行与调度', 'generate sync regenerate rerun backfill diagnose collect analyze refresh rerun_failed full_sync analyze_log analyze_batch cancel capture run schedule trigger dispatch test retry evaluate snapshot derive review repair send'],
  ['导入导出与分享', 'import export upload archive publish share'],
  ['配置与管理', 'watch model_manage auto_analysis notify credential rules gate reset sessions policy_edit action_grant github provider agent smtp oauth service schedule_approve channel'],
  ['删除与回退', 'delete remove_archive unschedule delete_history remove rollback cleanup clear'],
] as const
const actionCategories = new Map<string, string>()
for (const [category, suffixes] of categories) {
  for (const suffix of suffixes.split(' ')) actionCategories.set(suffix, category)
}
const overrides: Record<string, string> = {
  'actions.schedule.groups': '编辑与分派', 'actions.schedule.toggle': '执行与调度',
  'release.maintain': '配置与管理', 'contributor.publish': '配置与管理',
  'daily.config.contacts': '专项查看', 'notify.contacts': '配置与管理',
  'system.status': '专项查看', 'iam.user.status': '配置与管理',
  'code.maintain': '配置与管理', 'project.force_merge': '执行与调度',
  'config.ci.workflow_edit': '编辑与分派', 'config.ci.workflow_delete': '删除与回退',
}

export function permissionKind(page: PermissionPage, code: string) {
  if (code === page.full || code === page.summary) return '页面与数据'
  return overrides[code] ?? actionCategories.get(code.slice(code.lastIndexOf('.') + 1)) ?? '其他权限'
}

export function permissionRows(page: PermissionPage) {
  const groups = new Map<string, Permission[]>()
  for (const label of ['页面与数据', ...categories.map(([label]) => label), '其他权限']) {
    const entries = page.items.filter(p => permissionKind(page, p.code) === label)
    if (entries.length) groups.set(label, entries)
  }
  return groups
}

export function permissionLabel(page: PermissionPage, item: Permission) {
  if (item.code === page.summary) return '社区只读'
  if (item.code === page.full && page.summary) return '完整查看'
  return item.name
}

export function updateAutomatic(
  previous: ReadonlySet<string>, original: ReadonlySet<string>, before: Set<string>, after: Set<string>,
  explicit: ReadonlySet<string>,
) {
  const result = new Set(previous)
  // A later explicit batch selection adopts any already checked prerequisites.
  for (const code of explicit) result.delete(code)
  for (const code of new Set([...before, ...after])) {
    if (explicit.has(code) || before.has(code) === after.has(code)) continue
    if (after.has(code) === original.has(code)) result.delete(code)
    else result.add(code)
  }
  return result
}
