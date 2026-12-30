import { describe, expect, it } from 'vitest'
import type { DailyFailureJob } from '../services/ci'
import communityPages from '../communityPages.json'
import { canVisit, firstAllowedPage, permissionCheck } from '../utils/routeAccess'
import {
  buildProblemCategoryMetaMap,
  canEditDailyFailure,
  changedFailureFields,
  filterDailyFailureJobs,
  getEnabledProblemCategories,
  resolveAnalysisCategoryDisplay,
} from './dailyFailureHelpers'

const member = { username: 'alice', role: 'user' }
const own = ['ci.failure.read', 'ci.failure.update']
const defaults = [...own, 'ci.failure.update_all', 'daily.overview.read', 'home.read', 'main2main.read',
  ...Object.values(communityPages).map(page => page.permission).filter(code => code !== 'ci.report.summary')]

describe('community failure tracking', () => {
  it('lands on the overview without granting access to CI or Daily details', () => {
    const can = permissionCheck(defaults)
    expect(firstAllowedPage(can)).toBe('/')
    expect(firstAllowedPage(can, '/ci')).toBe('/ci/nightly-cases')
    expect(canVisit('/ci/daily-report', can)).toBe(false)
    expect(canVisit('/ci/daily-report', permissionCheck([...defaults, 'ci.report.summary']))).toBe(true)
    expect(canVisit('/daily-pipeline/overview', can)).toBe(true)
    expect(canVisit('/daily-pipeline/collection/runs/1', can)).toBe(false)
    expect(canVisit('/ci/runs/1', can)).toBe(false)
  })

  it.each(['alice', 'bob', null])('checks single-row scope for owner %s', owner => {
    const row = { owner }
    expect(canEditDailyFailure(permissionCheck(defaults), member, row)).toBe(true)
    expect(canEditDailyFailure(permissionCheck(own), member, row)).toBe(owner === 'alice')
    expect(canEditDailyFailure(permissionCheck(['ci.failure.read', 'ci.failure.update_all']), member, row)).toBe(false)
    expect(canEditDailyFailure(permissionCheck(defaults), undefined, row)).toBe(false)
  })

  it('keeps admin editing separate from assignment and does not bypass missing update rights', () => {
    const admin = { ...member, role: 'admin' }
    expect(canEditDailyFailure(permissionCheck(own), admin, { owner: null })).toBe(true)
    expect(canEditDailyFailure(permissionCheck(['ci.failure.read']), admin, { owner: null })).toBe(false)
  })

  it('only patches changed values, including explicit clears, without overwriting other editors', () => {
    const job = {
      processing_status: '处理中', problem_category: '代码问题，环境问题', related_pr: '123',
      notes: 'old', processing_time: '2026-01-02T08:00:00+08:00', owner: 'bob',
      problem_description: '旧描述', dts_ticket: 'DTS001', introduced_pr: '29067',
    } as DailyFailureJob
    expect(changedFailureFields(job, {
      processing_status: '处理中', problem_category: '代码问题,环境问题', related_pr: null,
      notes: 'new', processing_time: '2026-01-02T00:00:00.000Z', is_ci_issue: false, closure_time: null,
      problem_description: '旧描述', dts_ticket: null, introduced_pr: '29068', fixed_pr: '123',
    })).toEqual({
      notes: 'new',
      related_pr: null,
      is_ci_issue: false,
      dts_ticket: null,
      introduced_pr: '29068',
    })
  })

  it('detects explicit clear on fixed_pr backed by legacy related_pr and matches keyword filters', () => {
    const legacyJob = {
      id: 1,
      job_id: 101,
      run_id: 201,
      workflow_name: 'Nightly-A3',
      job_name: 'single-node (main, model)',
      processing_status: '未处理',
      related_pr: '1234',
      dts_ticket: 'DTS202612290099',
      introduced_pr: '29067',
      _date: '2026-12-29',
    } as DailyFailureJob & { _date: string }
    expect(changedFailureFields(legacyJob, { fixed_pr: null })).toEqual({ fixed_pr: null })
    expect(filterDailyFailureJobs([legacyJob], { keyword: 'dts202612290099' })).toHaveLength(1)
    expect(filterDailyFailureJobs([legacyJob], { keyword: '29067' })).toHaveLength(1)
  })

  it('filters enabled custom problem categories while retaining custom colors for disabled tags', () => {
    const items = [
      { name: '算子问题', color: 'green', enabled: true },
      { name: '代码问题', color: 'geekblue', enabled: false },
      { name: 'CANN回退', color: 'volcano', enabled: true },
    ]
    expect(getEnabledProblemCategories(items).map((item) => item.name)).toEqual(['算子问题', 'CANN回退'])
    const meta = buildProblemCategoryMetaMap(items)
    expect(meta['算子问题']).toEqual({ color: 'green', label: '算子问题', enabled: true })
    expect(meta['代码问题']).toEqual({ color: 'geekblue', label: '代码问题', enabled: false })
    expect(meta['环境问题']?.color).toBe('orange')
  })

  it('resolves AI analysis primary and secondary tags to renamed configured labels via stable IDs', () => {
    const items = [
      { id: 'cat_code', name: '代码缺陷', color: 'geekblue', enabled: true },
      { id: 'cat_environment', name: '环境问题a', color: 'gold', enabled: true },
    ]
    const meta = buildProblemCategoryMetaMap(items)
    expect(meta.environment).toEqual({ color: 'gold', label: '环境问题a', enabled: true })
    expect(meta['环境问题']).toEqual({ color: 'gold', label: '环境问题a', enabled: true })

    const display = resolveAnalysisCategoryDisplay(
      {
        problem_category: '环境问题',
        evidence_ledger: {
          classification: {
            category: 'environment',
            secondary_categories: ['code', 'environment'],
          },
        },
      },
      meta,
    )
    expect(display.primary).toEqual({ color: 'gold', label: '环境问题a' })
    expect(display.secondary).toEqual([{ key: 'code:代码缺陷', color: 'geekblue', label: '代码缺陷' }])
  })
})
