import { describe, expect, it, vi } from 'vitest'
import { renderToStaticMarkup } from 'react-dom/server'
import { QueryClient, QueryClientProvider } from '@tanstack/react-query'
import WorkflowActionSchedules from './WorkflowActionSchedules'
import type { CommandSchedule } from '../services/workflowActions'
import { usePermissions } from '../hooks/usePermissions'

vi.mock('../hooks/usePermissions', () => ({ usePermissions: vi.fn() }))

const commands = [
  {
    id: 1,
    name: 'main 分支冒烟执行',
    description: '触发 main 分支冒烟测试',
    params: [{ name: 'BRANCH', type: 'string' as const, label: '目标分支', required: true, default: 'main' }],
  },
]

const userGroups = [{ id: 1, name: 'releases/v0.35.0rc' }]

const base = {
  function_id: 1,
  function_name: 'main 分支冒烟执行',
  kind: 'weekly' as const,
  run_at: null,
  time_hhmm: '02:00',
  weekdays: [0, 2],
  enabled: true,
  setter_username: 'admin',
  next_run_at: '2027-01-05T01:00:00',
  last_run_at: '2026-12-28T01:00:00',
  last_ok: true,
  last_msg: '已加入执行队列（#7）',
  created_at: '2026-12-01T00:00:00',
  updated_at: '2026-12-01T00:00:00',
}

const auto: CommandSchedule = { ...base, id: 1, event: { BRANCH: 'main' }, group: 'main', group_name: null }
const manual: CommandSchedule = {
  ...base, id: 2, event: { BRANCH: 'main' }, group: 'releases/v0.35.0rc', group_name: 'releases/v0.35.0rc',
}
const other: CommandSchedule = { ...base, id: 3, event: {}, group: '其他', group_name: null }

function render(permission: boolean, rows: CommandSchedule[], codes?: string[], client = new QueryClient()) {
  vi.mocked(usePermissions).mockReturnValue(code => codes === undefined || codes.includes(code))
  client.setQueryData(['workflow-actions-permission'], permission)
  client.setQueryData(['action-functions'], commands)
  client.setQueryData(['workflow-action-command-schedules'], rows)
  client.setQueryData(['workflow-action-command-schedule-groups'], userGroups)
  return renderToStaticMarkup(
    <QueryClientProvider client={client}><WorkflowActionSchedules /></QueryClientProvider>,
  )
}

const read = 'actions.schedule.read'
const run = 'actions.command.run'
const rowSwitch = (html: string) => html.match(/<button[^>]*aria-label="main 分支冒烟执行 启用状态"[^>]*>/)?.[0]
const editButton = (html: string) => html.match(/<button[^>]*aria-label="修改定时任务 main 分支冒烟执行"[^>]*>/)?.[0]

describe('command schedules page', () => {
  it('does not display cached tasks or query their data after losing page access', () => {
    const client = new QueryClient()
    const html = render(true, [auto], ['actions.schedule.delete'], client)
    expect(html).toBe('')
    for (const key of ['workflow-action-command-schedules', 'workflow-action-command-schedule-groups', 'action-functions']) {
      expect(client.getQueryCache().find({ queryKey: [key] })?.options).toMatchObject({ enabled: false })
    }
  })

  it('shows the read-only hint without the form, group tools or row actions', () => {
    const html = render(false, [auto])
    expect(html).toContain('只读')
    expect(html).toContain('main 分支冒烟执行')
    expect(html).not.toContain('>定时任务<')
    expect(html).not.toContain('添加分组')
    expect(html).not.toContain('立即执行')
    expect(html).not.toContain('删除分组')
    expect(html).not.toContain('拖动')
    expect(rowSwitch(html)).toContain('disabled')
  })

  it('does not use command metadata or legacy command grants for read-only schedules', () => {
    const client = new QueryClient()
    const html = render(true, [auto], [
      read, 'actions.command.read', run, 'actions.command.schedule', 'actions.command.unschedule', 'actions.command.trigger',
    ], client)
    expect(client.getQueryCache().find({ queryKey: ['action-functions'] })?.options).toMatchObject({ enabled: false })
    expect(html).toContain('只读')
    expect(html).toContain('BRANCH=main')
    expect(html).not.toContain('目标分支=main')
    expect(html).not.toContain('拖动')
    expect(html).not.toContain('立即执行')
    expect(html).not.toContain('删除')
    expect(rowSwitch(html)).toContain('disabled')
  })

  it('restricts an editor without toggle permission to disabled schedules', () => {
    const grants = [read, 'actions.schedule.edit', 'actions.command.read']
    const active = render(true, [auto], grants)
    expect(active).toContain('仅可新建或修改停用的任务')
    expect(active).toContain('目标分支=main')
    expect(active).not.toContain('添加分组')
    expect(active).not.toContain('立即执行')
    expect(rowSwitch(active)).toContain('disabled')
    expect(editButton(active)).toContain('disabled')
    const inactive = render(true, [{ ...auto, enabled: false }], grants)
    expect(editButton(inactive)).toBeDefined()
    expect(editButton(inactive)).not.toContain('disabled')
  })

  it('allows group changes without granting edits, execution or task deletion', () => {
    const html = render(true, [manual], [read, 'actions.schedule.groups'])
    expect(html).toContain('添加分组')
    expect(html).toContain('删除分组')
    expect(html).toContain('draggable="true"')
    expect(html).not.toContain('只读')
    expect(html).not.toContain('>定时任务<')
    expect(html).not.toContain('立即执行')
    expect(html).not.toContain('>删除<')
    expect(rowSwitch(html)).toContain('disabled')
  })

  it('requires command execution for toggle and trigger, and keeps them independent', () => {
    const blocked = render(true, [auto], [read, 'actions.schedule.toggle', 'actions.schedule.trigger'])
    expect(rowSwitch(blocked)).toContain('disabled')
    expect(blocked).not.toContain('立即执行')
    const toggle = render(true, [auto], [read, run, 'actions.schedule.toggle'])
    expect(rowSwitch(toggle)).toBeDefined()
    expect(rowSwitch(toggle)).not.toContain('disabled')
    expect(toggle).not.toContain('立即执行')
    expect(toggle).not.toContain('只读')
    const trigger = render(true, [auto], [read, run, 'actions.schedule.trigger'])
    expect(rowSwitch(trigger)).toContain('disabled')
    expect(trigger).toContain('立即执行')
    expect(trigger).not.toContain('删除')
  })

  it('allows deleting a task without managing its group', () => {
    const html = render(true, [manual], [read, 'actions.schedule.delete'])
    expect(html).toContain('删除')
    expect(html).not.toContain('删除分组')
    expect(html).not.toContain('立即执行')
    expect(html).not.toContain('>定时任务<')
    expect(html).not.toContain('拖动')
  })

  it('renders the create form, the group tools and the schedule row', () => {
    const html = render(true, [auto])
    expect(html).toContain('>定时任务<')
    expect(html).toContain('命令')
    expect(html).toContain('频率')
    expect(html).toContain('添加分组')
    expect(html).toContain('main 分支冒烟执行')
    expect(html).toContain('目标分支=main')
    expect(html).toContain('每周 一、三 02:00')
    expect(html).toContain('2027-01-05 09:00:00')
    expect(html).toContain('已触发')
    expect(html).toContain('立即执行')
    expect(html).toContain('自动')
  })

  it('orders groups main, releases, other and marks manual assignments', () => {
    const html = render(true, [other, manual, auto])
    const main = html.indexOf('schedule-group-name">main<')
    const releases = html.indexOf('schedule-group-name">releases/v0.35.0rc<')
    const fallback = html.indexOf('schedule-group-name">其他<')
    expect(main).toBeGreaterThan(-1)
    expect(releases).toBeGreaterThan(main)
    expect(fallback).toBeGreaterThan(releases)
    expect(html).toContain('手动')
    expect(html).toContain('删除分组')
  })
})
