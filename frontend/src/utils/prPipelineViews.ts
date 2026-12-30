// Keep the original URL as the overview so pinned links and the community summary still work.
export const prPipelineViews = [
  { id: 'overview', path: '/pr-pipeline', name: '流水线概览' },
  { id: 'kanban', path: '/pr-pipeline/kanban', name: '阶段看板' },
  { id: 'list', path: '/pr-pipeline/list', name: 'PR 列表' },
  { id: 'metrics', path: '/pr-pipeline/metrics', name: '效能指标' },
  { id: 'contributors', path: '/pr-pipeline/contributors', name: '作者与评审人' },
] as const

export type PRPipelineView = (typeof prPipelineViews)[number]

export const isPRDetailPath = (path: string) => /^\/pr-pipeline\/\d+$/.test(path)

export const prStageLabels: Record<string, string> = {
  submitted: '已提交',
  reviewing: '评审中',
  approved: '已获批准',
  ci_running: 'CI 运行中',
  ci_passed: 'CI 通过',
  ci_failed: 'CI 失败',
  merging: 'CI 通过且已获批准',
  merged: '已合并',
  closed: '已关闭',
}
