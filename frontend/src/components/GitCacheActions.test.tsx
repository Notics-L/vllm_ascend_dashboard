import { renderToStaticMarkup } from 'react-dom/server'
import { expect, it, vi } from 'vitest'
import GitCacheActions, { type CacheAction } from './GitCacheActions'

function buttons(pending: CacheAction | null) {
  const onAction = vi.fn()
  const html = renderToStaticMarkup(
    <GitCacheActions pending={pending} onSync={onAction} onFix={onAction} onRebuild={onAction} />,
  )
  return html.match(/<button\b[\s\S]*?<\/button>/g) ?? []
}

it.each(['ascend', 'vllm', 'all'] as const)('only spins the requested repository: %s', repo => {
  const rows = buttons(repo)
  const pending = rows.filter(row => row.includes('ant-btn-loading'))
  expect(pending).toHaveLength(1)
  expect(pending[0]).toContain(repo === 'all' ? '同步所有仓库' : `同步 ${repo} 仓库`)
  expect(rows.filter(row => row.includes('disabled='))).toHaveLength(4)
})

it('leaves progress to the confirmation dialog, then restores all actions', () => {
  for (const action of ['fix', 'rebuild'] as const) {
    const rows = buttons(action)
    expect(rows).toHaveLength(5)
    expect(rows.every(row => row.includes('disabled=') && !row.includes('ant-btn-loading'))).toBe(true)
  }
  expect(buttons(null).join('')).not.toMatch(/disabled=|ant-btn-loading/)
})
