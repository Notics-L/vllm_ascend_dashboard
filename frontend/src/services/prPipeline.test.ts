import dayjs from 'dayjs'
import { beforeEach, describe, expect, it, vi } from 'vitest'
import { resolvePRFilters } from '../utils/prPipelineFilters'
import { getBranches, getContributors, getKanban, getList, getMetrics, getOverview, getTrends } from './prPipeline'

const { get } = vi.hoisted(() => ({ get: vi.fn() }))
vi.mock('./api', () => ({ default: { get } }))

const signal = new AbortController().signal
const today = '2024-12-30'
const selected = { base_branch: ['main', 'release/1'], start_date: '2024-12-24', end_date: today }

beforeEach(() => {
  get.mockReset()
  get.mockResolvedValue({ data: {} })
})

describe('PR 流水线概览与效能指标', () => {
  it('快捷日期包含当天，按选择的创建日期与目标分支读取', async () => {
    const { scope } = resolvePRFilters({ preset: '7d', branches: ['release/1', 'main', 'main'] }, today)
    expect(scope).toEqual(selected)
    expect(resolvePRFilters({ preset: 'today', branches: [] }, today).scope).toEqual({ start_date: today, end_date: today })
    expect(resolvePRFilters({ preset: '30d', branches: [] }, today).scope.start_date).toBe('2024-12-01')
    expect(resolvePRFilters({ preset: 'all', branches: [] }, today).scope).toEqual({ all_time: true })
    const custom = resolvePRFilters({ preset: 'custom', branches: [], range: [dayjs('2024-11-01'), dayjs('2024-11-03')] }, today)
    expect(custom.scope).toEqual({ start_date: '2024-11-01', end_date: '2024-11-03' })
    await getOverview(scope, signal)
    await getTrends(scope, signal)
    await getMetrics(scope, signal)
    await getList({ scope, state: 'open', page: 2 }, signal)
    expect(get.mock.calls.map(([url]) => url)).toEqual([
      '/pr-pipeline/overview', '/pr-pipeline/trends', '/pr-pipeline/metrics', '/pr-pipeline/list',
    ])
    for (const [, config] of get.mock.calls) {
      expect(config.params).toMatchObject(selected)
      expect(config.paramsSerializer).toEqual({ indexes: null })
    }
    expect(get.mock.calls[3][1].params).toEqual({ ...selected, state: 'open', page: 2 })
  })

  it('普通子页面请求不继承概览的筛选项', async () => {
    await getOverview(selected, signal)
    await getKanban(signal, 'open', true, 20)
    await getList({ page: 1 }, signal)
    await getMetrics({ all_time: true }, signal)
    await getContributors(7, signal, 'author', 0, 20)
    expect(get.mock.calls.slice(1).map(([, config]) => config.params)).toEqual([
      { state: 'open', include_draft: true, limit_per_stage: 20 },
      { page: 1 }, { all_time: true }, { days: 7, type: 'author', skip: 0, limit: 20 },
    ])
  })

  it('旧接口按北京时间转换到 UTC，使用筛选后的列表总数', async () => {
    get.mockRejectedValueOnce({ isAxiosError: true, response: { status: 422 } })
      .mockResolvedValueOnce({ data: { items: [{ base_branch: 'main' }] } })
    expect(await getBranches(signal)).toEqual({ legacy: true, branches: ['main'] })
    get.mockClear()
    get.mockImplementation(async (_url, { params }) => ({
      data: params.state === 'open'
        ? { total: 1, items: [{ pipeline_stage: 'ci_failed', is_draft: true }] }
        : { total: 0, items: [] },
    }))
    const scope = { ...selected, base_branch: ['main'], legacy: true as const }
    const overview = await getOverview(scope, signal)
    expect(overview).toMatchObject({ open_count: 1, draft_count: 1, pipeline_stage_distribution: { ci_failed: 1 } })
    await getList({ scope, page: 1 }, signal)
    for (const [url, config] of get.mock.calls) {
      expect(url).toBe('/pr-pipeline/list')
      expect(config.params).toMatchObject({
        date_from: '2024-12-23T16:00:00.000Z',
        date_to: '2024-12-30T15:59:59.999999Z',
        base_branch: 'main',
      })
    }
  })

  it('旧接口对筛选后的多页样本计算中位数、P90 和慢合并列表', async () => {
    const rows = Array.from({ length: 10 }, (_, i) => ({
      pr_number: i + 1, state: 'merged', title: 'Demo', created_at: '2024-12-25T00:00:00',
      merged_at: `2024-12-25T${String(i + 1).padStart(2, '0')}:00:00Z`,
      first_review_at: '2024-12-25T00:30:00Z', first_approved_at: '2024-12-25T00:45:00Z',
    }))
    get.mockImplementation(async (_url, { params }) => ({
      data: { items: rows.slice((params.page - 1) * 3, params.page * 3), page_size: 3, total: rows.length },
    }))
    const metrics = await getMetrics({ ...selected, base_branch: ['main'], legacy: true }, signal)
    expect(metrics.total_cycle_hours).toEqual({ avg: 5.5, p50: 5.5, p90: 9, count: 10 })
    expect(metrics.first_response_hours.avg).toBe(0.5)
    expect(metrics.ci_duration_hours.count).toBe(0)
    expect(metrics.slowest_prs[0].pr_number).toBe(10)
    expect(metrics.survival_distribution[1].cumulative_percent).toBe(100)
    expect(get).toHaveBeenCalledTimes(4)
    for (const [url, config] of get.mock.calls) {
      expect(url).toBe('/pr-pipeline/list')
      expect(config.params).toMatchObject({ base_branch: 'main', date_from: '2024-12-23T16:00:00.000Z' })
    }
  })

  it('旧接口仅在全部记录被覆盖时复用一年的统计', async () => {
    get.mockResolvedValueOnce({ data: { total: 0 } }).mockResolvedValueOnce({ data: { slowest_prs: [] } })
    await getMetrics({ all_time: true, legacy: true }, signal)
    expect(get.mock.calls[1][0]).toBe('/pr-pipeline/metrics')
    expect(get.mock.calls[1][1].params).toEqual({ days: 365 })
    get.mockClear()
    get.mockResolvedValueOnce({ data: { total: 1 } })
      .mockResolvedValueOnce({ data: { total: 1, items: [{ state: 'open' }] } })
    const metrics = await getMetrics({ all_time: true, legacy: true }, signal)
    expect(metrics.total_cycle_hours.count).toBe(0)
    expect(get.mock.calls.every(([url]) => url === '/pr-pipeline/list')).toBe(true)
  })

  it('分支接口权限不足时不再请求列表', async () => {
    get.mockRejectedValueOnce({ isAxiosError: true, response: { status: 403 } })
    await expect(getBranches(signal)).rejects.toMatchObject({ response: { status: 403 } })
    expect(get).toHaveBeenCalledTimes(1)
  })

  it('旧版看板错误返回空时核对非草稿列表', async () => {
    get.mockResolvedValueOnce({ data: { submitted: [] } })
      .mockResolvedValueOnce({ data: { total: 1, items: [{ pr_number: 7, pipeline_stage: 'ci_passed' }] } })
    const board = await getKanban(signal, 'open', false, 20)
    expect(board.ci_passed).toHaveLength(1)
    expect(get.mock.calls[1][1].params).toEqual({ state: 'open', is_draft: false, page_size: 20 })
  })

  it('旧版看板选择全部且包含草稿时不附加状态和草稿限制', async () => {
    get.mockResolvedValueOnce({ data: { merged: [] } })
      .mockResolvedValueOnce({ data: { total: 1, items: [{ pr_number: 8, pipeline_stage: 'merged' }] } })
    const board = await getKanban(signal, 'all', true, 20)
    expect(board.merged).toHaveLength(1)
    expect(get.mock.calls[1][1].params).toEqual({ page_size: 20 })
  })
})
