import api from './api'

export interface IssueLabel {
  name: string | null
  color: string | null
}

export interface IssueRow {
  number: number | null
  title: string
  state: string | null
  html_url: string | null
  author: string | null
  labels: IssueLabel[]
  assignees: string[]
  comments: number
  created_at: string | null
  updated_at: string | null
  closed_at: string | null
}

export interface TrendPoint {
  week: string
  created: number
  closed: number
}

export interface LabelCount {
  name: string
  count: number
  /** 其中仍未关闭（state=open）的数量 */
  open_count?: number
  color: string | null
}

export interface IssueBoardOverview {
  available: boolean
  reason?: string
  repository: string
  days: number
  generated_at?: string
  cached?: boolean
  truncated?: boolean
  totals?: { open: number; closed: number }
  period?: {
    start: string
    created: number
    closed: number
    avg_close_days: number | null
    close_sample: number
  }
  trend?: TrendPoint[]
  labels?: LabelCount[]
  // 本周（自然周，周一起）新增 issue 的标签分布，「未添加标签」排第一
  week_start?: string
  labels_weekly?: LabelCount[]
  // 当天（UTC 自然日）新增 issue 的标签分布，「未添加标签」排第一
  today?: string
  labels_daily?: LabelCount[]
}

export interface IssueBoardList {
  available: boolean
  reason?: string
  repository?: string
  items: IssueRow[]
  total: number
  page: number
  page_size: number
  truncated?: boolean
}

export interface IssueQuery {
  state?: 'all' | 'open' | 'closed'
  label?: string
  author?: string
  keyword?: string
  sort?: 'created' | 'updated' | 'comments'
  /** 创建时间起（含），YYYY-MM-DD */
  created_from?: string
  /** 创建时间止（含），YYYY-MM-DD */
  created_to?: string
  page?: number
  page_size?: number
}

export async function getIssueBoardOverview(days: number): Promise<IssueBoardOverview> {
  const { data } = await api.get<IssueBoardOverview>('/issue-board/overview', { params: { days } })
  return data
}

export async function listIssueBoardIssues(params: IssueQuery): Promise<IssueBoardList> {
  const { data } = await api.get<IssueBoardList>('/issue-board/issues', { params })
  return data
}
