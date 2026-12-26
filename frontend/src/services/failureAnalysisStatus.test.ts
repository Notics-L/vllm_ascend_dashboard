import { describe, expect, it, vi } from 'vitest'
import { getAnalysisStatusInfo } from './failureAnalysis'

vi.mock('./api', () => ({ default: {}, longTimeoutApiClient: {} }))

describe('analysis status', () => {
  it.each([
    ['analyzing', 'queued', '排队中'],
    ['pending', 'queued', '排队中'],
    ['analyzing', 'investigating', '分析中'],
    ['completed', 'queued', '已完成'],
    ['failed', 'queued', '分析失败'],
    ['cancelled', 'queued', '已取消'],
    ['pending', null, '待分析'],
  ])('shows %s with phase %s as %s', (analysis_status, analysis_phase, label) => {
    expect(getAnalysisStatusInfo({ analysis_status, analysis_phase }).label).toBe(label)
  })
})
