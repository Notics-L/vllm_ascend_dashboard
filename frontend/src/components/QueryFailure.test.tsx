import { renderToStaticMarkup } from 'react-dom/server'
import { describe, expect, it } from 'vitest'
import { QueryFailure } from './QueryFailure'

describe('query feedback', () => {
  it('offers a visible retry and separates missing endpoints from empty results', () => {
    const error = { isAxiosError: true, response: { status: 404 } }
    const html = renderToStaticMarkup(
      <QueryFailure subject="用例" error={error} onRetry={() => undefined} retrying={false} />,
    )
    expect(html).toContain('用例加载失败')
    expect(html).toContain('404')
    expect(html).toContain('重试')
    expect(html).not.toContain('暂无数据')
  })

  it('warns that visible results are stale after a failed refresh', () => {
    const html = renderToStaticMarkup(
      <QueryFailure subject="用例" hasData onRetry={() => undefined} retrying={false} />,
    )
    expect(html).toContain('当前显示上次加载的结果')
    expect(html).not.toContain('404')
  })
})
