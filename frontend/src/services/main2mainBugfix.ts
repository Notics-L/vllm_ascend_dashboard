import api from './api'

export const conclusions = ['不受影响', '直接继承修复', '需要适配', '待确认']
export const statuses = ['静态闭环', '待最小回归', '待适配', '待确认']
export const filterLabels = {
  ascend_conclusion: 'Ascend 结论',
  status: '状态',
  owner: '第一责任人',
  responsibility_area: '责任田',
  special_owner: '专项负责人',
}
export type Filter = keyof typeof filterLabels
export type Filters = Partial<Record<Filter | 'q', string>>
export type Edits = Partial<
  Record<Exclude<Filter, 'ascend_conclusion'> | 'closure_pr' | 'archive_scenario', string>
>
export type Ticket = Record<
  | keyof Edits
  | 'pr_number'
  | 'pr_title'
  | 'upstream_pr_url'
  | 'merge_time'
  | 'merge_sha'
  | 'bugfix_summary'
  | 'impact_scenario'
  | 'ascend_conclusion'
  | 'closed_at',
  string | null
> & {
  id: number
  revision: number
  areas: string[]
  check: 'pending' | 'unavailable' | null
}
export interface Summary {
  total: number
  batches: number
  sequence: number
  synced_at: string | null
  sync_enabled: boolean
  sync_running: boolean
  failed: boolean
  latest: Pick<Ticket, 'merge_time' | 'merge_sha' | 'upstream_pr_url'> | null
  today: { new: number; adapt: number; pending: number; closed: number }
  conclusions: Record<string, number>
  statuses: Record<string, number>
  tracked: number
  options: Record<Exclude<Filter, 'ascend_conclusion' | 'status'>, string[]>
}
export interface Page {
  page: number
  page_size: number
  total: number
  items: Ticket[]
}
export interface Batch {
  id: number
  filename: string
  imported_at: string
  row_count: number
  new_count: number
  changed_count: number
  unchanged_count: number
  warnings: number
}
export type Fields = Record<string, string | null>
export type Detail = Ticket & {
  analysis: Fields
  audit: {
    id: number
    at: string
    actor: string
    changes: Record<string, [string | null, string | null]>
  }[]
  snapshots: {
    id: number
    at: string
    batch: number
    type: string
    data: Fields
  }[]
}

const root = '/main2main/bugfix'
export type SyncResult =
  | { status: 'queued' | 'running' }
  | { status: 'completed'; applied: number; rows: { import_batches: number; bugfix_items: number } }

export const queryKey = ['main2main-bugfix'] as const
export const bugfix = {
  summary: async (cached?: Summary) => {
    if (cached?.sync_running) {
      const { data } = await api.get<Pick<Summary, 'sync_running'>>(root + '/summary', {
        params: { sync_only: true },
      })
      if (data.sync_running) return cached
    }
    return (await api.get<Summary>(root + '/summary')).data
  },
  sync: async () => (await api.post<SyncResult>(root + '/sync')).data,
  items: async (params: Filters & { page: number; page_size: number }) =>
    (await api.get<Page>(root + '/items', { params })).data,
  detail: async (id: number) => (await api.get<Detail>(root + '/items/' + id)).data,
  save: async (id: number, revision: number, changes: Edits) =>
    (await api.patch<Ticket>(root + '/items/' + id, { revision, ...changes })).data,
  imports: async () => (await api.get<Batch[]>(root + '/imports')).data,
}
