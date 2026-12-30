import { describe, expect, it } from 'vitest'
import menu from '../../permissions.json'
import summaries from '../../communityPages.json'
import type { Permission } from '../../services/iam'
import { changeSelection } from './selection'
import { groupPermissions, moduleCoverage, pageAccess, permissionRows, updateAutomatic } from './permissionGroups'

const item = (code: string, feature: string, ...requires: string[]): Permission =>
  ({ code, name: code, description: '', feature, level: 'O', requires })

describe('permission center grouping', () => {
  it('selects command schedules separately from workflow scheduling, including page-wide changes', () => {
    const command = 'Actions / 命令触发'
    const schedule = 'Actions / 定时任务'
    const read = 'actions.schedule.read'
    const catalog = [
      item('actions.command.read', command),
      item('actions.command.run', command, 'actions.command.read'),
      item('actions.command.schedule', command, 'actions.command.read'),
      item(read, schedule),
      item('actions.schedule.edit', schedule, read, 'actions.command.read'),
      item('actions.schedule.groups', schedule, read),
      item('actions.schedule.toggle', schedule, read, 'actions.command.run'),
      item('actions.schedule.trigger', schedule, read, 'actions.command.run'),
      item('actions.schedule.delete', schedule, read),
    ]
    const page = groupPermissions(catalog).find(p => p.full === read)!
    expect(page.label).toBe('触发命令 / 定时任务')
    expect([...permissionRows(page)].map(([kind, entries]) => [kind, entries.map(p => p.code)])).toEqual([
      ['页面与数据', [read]],
      ['编辑与分派', ['actions.schedule.edit', 'actions.schedule.groups']],
      ['执行与调度', ['actions.schedule.toggle', 'actions.schedule.trigger']],
      ['删除与回退', ['actions.schedule.delete']],
    ])
    const targets = page.items.map(p => p.code)
    expect(changeSelection(catalog, [], 'actions.schedule.groups', true)).toEqual(['actions.schedule.groups', read])
    const all = changeSelection(catalog, [], targets, true)
    expect(all).toEqual(['actions.command.read', 'actions.command.run', ...targets].sort())
    const automatic = updateAutomatic(new Set(), new Set(), new Set(), new Set(all), new Set(targets))
    expect(changeSelection(catalog, all, targets, false, undefined, automatic)).toEqual([])
    expect(changeSelection(catalog, all, 'actions.schedule.toggle', false, undefined, automatic))
      .toContain('actions.command.run') // still required by "立即执行"
    const manual = updateAutomatic(automatic, new Set(), new Set(all), new Set(all), new Set(['actions.command.run']))
    expect(changeSelection(catalog, all, read, false, undefined, manual)).toEqual(['actions.command.read', 'actions.command.run'])
    expect(changeSelection(catalog, all, read, false)).toEqual(['actions.command.read', 'actions.command.run'])
  })

  it('groups the PR views under one grant while counting only the overview for summary access', () => {
    const pages = groupPermissions([item('pr.read', 'PR 流水线'), item('pr.summary', 'PR 流水线')])
    expect(pages).toHaveLength(1)
    expect(pages[0].label).toBe('PR 流水线 / 流水线概览、阶段看板、PR 列表、效能指标、作者与评审人')
    expect(moduleCoverage(pages, new Set(['pr.read'])).get('delivery')?.count).toBe(5)
    expect(moduleCoverage(pages, new Set(['pr.summary'])).get('delivery')?.count).toBe(1)
  })

  it('lists image pages in sidebar order without duplicating the shared monitor grant', () => {
    const pages = groupPermissions([
      item('image.monitor.read', '定时监控'), item('image.build.read', '镜像构建'),
    ])
    expect(pages.map(page => page.paths)).toEqual([
      ['/image-build'], ['/image-build-overview', '/image-build-monitor'],
    ])
    expect(pages[1].label).toBe('镜像 / 日构建镜像、镜像 / 定时监控')
    expect(pages[1].items.map(entry => entry.code)).toEqual(['image.monitor.read'])
    expect(moduleCoverage(pages, new Set(['image.monitor.read'])).get('delivery')?.count).toBe(2)
  })

  it('links every menu and its optional community view to one page, regardless of catalog order', () => {
    const catalog = [
      ...Object.entries(summaries).map(([path, summary]) => item(summary.permission, menu[path as keyof typeof menu])),
      ...Array.from(new Set(Object.values(menu)), code => item(code, code)),
    ]
    const pages = groupPermissions(catalog)
    expect(pages.flatMap(p => p.paths).sort()).toEqual(Object.keys(menu).sort())
    for (const page of pages) {
      for (const path of page.paths) expect(menu[path as keyof typeof menu]).toBe(page.full)
    }
    expect(pages.flatMap(p => p.items.map(entry => entry.code)).sort()).toEqual(catalog.map(p => p.code).sort())
    const full = new Set(catalog.map(p => p.code))
    const coverage = moduleCoverage(pages, full)
    expect([...coverage.values()].reduce((n, entry) => n + entry.count, 0)).toBe(Object.keys(menu).length)
    const page = pages.find(p => p.path === '/ci/workflow-status')!
    expect(pageAccess(page, full)).toBe('完整查看')
    expect(pageAccess(page, new Set(['ci.workflow.summary']))).toBe('社区只读')
    expect(pageAccess(page, new Set())).toBeNull()
  })

  it('keeps new operations visible, separates access from edits and excludes non-grantable entries', () => {
    const pages = groupPermissions([
      item('ci.failure.read', '失败追踪'), item('ci.failure.update_all', '失败追踪'),
      item('ci.failure.analyze_batch', '失败追踪'), item('ci.failure.new_op', '失败追踪'),
      item('custom.feature', '未注册页面'), { ...item('private', '外部系统'), level: 'N' },
    ])
    expect(pages).toHaveLength(2)
    expect(pages[0].label).toBe('Nightly 冒烟 / 每日失败追踪')
    expect([...permissionRows(pages[0]).keys()]).toEqual(['页面与数据', '编辑与分派', '执行与调度', '其他权限'])
    expect(pages[1].sectionKey).toBe('other')
    expect(moduleCoverage(pages, new Set(['custom.feature'])).size).toBe(0)
  })

  it('labels only cross-page dependencies as automatic when selecting a complete page', () => {
    const initial = new Set<string>()
    const targets = new Set(['diagnosis.read', 'diagnosis.jobs'])
    const grants = new Set([...targets, 'ci.workflow.read'])
    const automatic = updateAutomatic(initial, initial, initial, grants, targets)
    expect([...automatic]).toEqual(['ci.workflow.read'])
    expect([...updateAutomatic(initial, grants, grants, initial, targets)]).toEqual(['ci.workflow.read'])
  })

  it('tracks linked changes across modules and forgets them when reverted', () => {
    const catalog = [
      item('ci.workflow.read', 'Workflow 状态'), item('diagnosis.read', '定位'),
      item('diagnosis.jobs', '定位', 'diagnosis.read', 'ci.workflow.read'),
    ]
    const original = new Set(['diagnosis.read'])
    const next = new Set(changeSelection(catalog, [...original], 'diagnosis.jobs', true))
    const linked = updateAutomatic(new Set(), original, original, next, new Set(['diagnosis.jobs']))
    expect([...linked]).toEqual(['ci.workflow.read'])
    const back = new Set(changeSelection(catalog, [...next], 'ci.workflow.read', false))
    expect(back).toEqual(original)
    expect(updateAutomatic(linked, original, next, back, new Set(['ci.workflow.read'])).size).toBe(0)
    expect([...updateAutomatic(new Set(), next, next, back, new Set(['ci.workflow.read']))]).toEqual(['diagnosis.jobs'])
  })
})
