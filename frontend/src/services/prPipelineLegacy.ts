// Compatibility for API deployments where only /list understands branch and creation dates.
// Only use aggregates that cover the requested selection.
import dayjs from 'dayjs'
import utc from 'dayjs/plugin/utc'
import type {
  PRPipelineKanban, PRPipelineListResponse, PRPipelineMetrics, PRPipelineOverview,
  PRPipelinePercentileMetric, PRScope,
} from './prPipeline'

dayjs.extend(utc)

type ListReader = (params: object, signal: AbortSignal) => Promise<PRPipelineListResponse>
const stages = ['submitted', 'reviewing', 'approved', 'ci_running', 'ci_passed', 'ci_failed', 'merging'] as const

export function listFilters({ base_branch, start_date, end_date, all_time }: PRScope) {
  if (base_branch && base_branch.length > 1) throw new Error('Only one target branch is supported')
  const dates = all_time ? {} : {
    date_from: dayjs(`${start_date}T00:00:00+08:00`).toISOString(),
    date_to: dayjs(`${end_date}T23:59:59.999+08:00`).toISOString().replace('.999Z', '.999999Z'),
  }
  return { ...dates, base_branch: base_branch?.[0] }
}

const roundTenth = (n: number) => Math.round(n * 10) / 10

function summarize(values: number[]): PRPipelinePercentileMetric {
  const count = values.length
  if (!count) return { count, p50: null, p90: null, avg: null }
  values.sort((a, b) => a - b)
  const middle = Math.floor(count / 2)
  return {
    count,
    p50: roundTenth(count % 2 ? values[middle] : (values[middle - 1] + values[middle]) / 2),
    p90: roundTenth(values[Math.ceil(count * 0.9) - 1]),
    avg: roundTenth(values.reduce((a, b) => a + b, 0) / count),
  }
}

function addDuration(samples: number[], start: string | null, end: string | null) {
  if (!start || !end) return
  const duration = (dayjs.utc(end).valueOf() - dayjs.utc(start).valueOf()) / 3_600_000
  if (!Number.isFinite(duration)) return
  samples.push(duration)
  return duration
}

export async function getListMetrics(
  read: ListReader,
  readYear: (signal: AbortSignal) => Promise<PRPipelineMetrics>,
  scope: PRScope,
  parentSignal: AbortSignal,
) {
  const signal = AbortSignal.any([parentSignal, AbortSignal.timeout(15_000)])
  // A legacy server accepts at most 365 rolling days. Verify that this covers
  // every PR before using the fast aggregate for an unfiltered request.
  if (scope.all_time && !scope.base_branch?.length) {
    const older = await read({ date_to: dayjs().subtract(364, 'day').toISOString(), page_size: 1 }, signal)
    if (older.total === 0) return readYear(signal)
  }

  const first: number[] = [], approval: number[] = [], ci: number[] = [], cycle: number[] = []
  const slowest: { pr_number: number; title: string; hours: number }[] = []
  const params = { ...listFilters(scope), sort_by: 'id', sort_order: 'asc', page_size: 100 }
  const collect = ({ items }: PRPipelineListResponse) => {
    // Retain only elapsed times and the ten visible links, never raw list pages.
    for (const pr of items) {
      addDuration(first, pr.created_at, pr.first_review_at)
      addDuration(approval, pr.first_review_at, pr.first_approved_at)
      addDuration(ci, pr.ci_started_at, pr.ci_completed_at)
      if (pr.state !== 'merged') continue
      const hours = addDuration(cycle, pr.created_at, pr.merged_at)
      if (hours != null) slowest.push({ pr_number: pr.pr_number, title: pr.title, hours: roundTenth(hours) })
    }
    slowest.sort((a, b) => b.hours - a.hours)
    slowest.splice(10)
    return items.length
  }
  const load = async (page: number) => {
    const result = await read({ ...params, page }, signal)
    return { total: result.total, size: result.page_size || params.page_size, count: collect(result) }
  }
  const { total, size, count } = await load(1)
  let processed = count
  for (let page = 2; page <= Math.ceil(total / size); page += 2) {
    const batch = [load(page)]
    if (page * size < total) batch.push(load(page + 1))
    for (const part of await Promise.all(batch)) processed += part.count
  }
  if (processed !== total) throw new Error('Incomplete PR metrics')
  const totalCycle = summarize(cycle)
  let merged = 0
  const distribution = cycle.length ? Array.from({ length: 31 }, (_, day) => {
    while (merged < cycle.length && cycle[merged] <= day * 24) merged++
    return { day, hours_threshold: day * 24, count: merged, cumulative_percent: roundTenth(merged / cycle.length * 100) }
  }) : []
  return {
    first_response_hours: summarize(first), review_to_approval_hours: summarize(approval),
    ci_duration_hours: summarize(ci), total_cycle_hours: totalCycle,
    survival_distribution: distribution, slowest_prs: slowest,
  }
}

async function stagePages(
  read: ListReader, filters: object, signal: AbortSignal, pageSize: number, includeFinished = false,
) {
  const keys = includeFinished ? [...stages, 'merged', 'closed'] as const : stages
  const pages: Record<string, PRPipelineListResponse> = {}
  for (let i = 0; i < keys.length; i += 3) {
    await Promise.all(keys.slice(i, i + 3).map(async stage => {
      pages[stage] = await read({ ...filters, pipeline_stage: stage, page_size: pageSize }, signal)
    }))
  }
  return pages
}

export async function getListBoard(
  read: ListReader, parentSignal: AbortSignal, state: string, includeDraft: boolean, limit: number,
): Promise<PRPipelineKanban> {
  const signal = AbortSignal.any([parentSignal, AbortSignal.timeout(15_000)])
  const filters = { state: state === 'open' ? state : undefined, is_draft: includeDraft ? undefined : false }
  const board: PRPipelineKanban = {
    submitted: [], reviewing: [], approved: [], ci_running: [], ci_passed: [],
    ci_failed: [], merging: [], merged: [], closed: [],
  }
  const first = await read({ ...filters, page_size: limit }, signal)
  if (first.items.length === first.total) {
    for (const pr of first.items) {
      const stage = (pr.pipeline_stage || 'submitted') as keyof PRPipelineKanban
      if (Object.prototype.hasOwnProperty.call(board, stage)) board[stage].push(pr)
    }
    return board
  }
  const pages = await stagePages(read, filters, signal, limit, state !== 'open')
  for (const stage of Object.keys(board) as (keyof PRPipelineKanban)[]) board[stage] = pages[stage]?.items ?? []
  return board
}

export async function getListOverview(read: ListReader, scope: PRScope, parentSignal: AbortSignal) {
  const signal = AbortSignal.any([parentSignal, AbortSignal.timeout(15_000)])
  const filters = listFilters(scope)
  const pending = { ...filters, state: 'open' }
  const [open, merged, closed] = await Promise.all([
    read({ ...pending, page_size: 20 }, signal),
    read({ ...filters, state: 'merged', page_size: 1 }, signal),
    read({ ...filters, state: 'closed', page_size: 1 }, signal),
  ])
  const distribution: PRPipelineOverview['pipeline_stage_distribution'] = {
    submitted: 0, reviewing: 0, approved: 0, ci_running: 0, ci_passed: 0,
    ci_failed: 0, merging: 0, merged: merged.total, closed: closed.total,
  }
  let drafts = 0
  if (open.total === open.items.length) {
    drafts = open.items.filter(pr => pr.is_draft).length
    for (const stage of stages) distribution[stage] = open.items.filter(pr => pr.pipeline_stage === stage).length
  } else {
    // These reads need only the filtered total, never all of the matching pages.
    const pages = await stagePages(read, pending, signal, 1)
    for (const stage of stages) distribution[stage] = pages[stage].total
    drafts = (await read({ ...pending, is_draft: true, page_size: 1 }, signal)).total
  }
  const latest = [open, merged, closed].map(page => page.items[0]?.updated_at).filter(Boolean).sort().pop()
  return {
    open_count: open.total, merged_count: merged.total, closed_count: closed.total, draft_count: drafts,
    pipeline_stage_distribution: distribution, last_sync_at: latest ?? null,
    recent_opened_count: open.total + merged.total + closed.total, recent_merged_count: merged.total,
    avg_time_to_first_review_hours: null, avg_time_to_merge_hours: null,
  }
}
