import { renderToStaticMarkup } from 'react-dom/server'
import { describe, expect, it } from 'vitest'
import { dailyTableRefresh } from './dailyTableRefresh'

function renderTable(refreshing: boolean, isLoading: boolean, isPlaceholderData = false) {
  const props = dailyTableRefresh(() => undefined, refreshing, false, { isLoading, isPlaceholderData })
  const html = renderToStaticMarkup(props.tableViewRender({}, <div>表格内容</div>))
  return { loading: props.loading, html }
}

describe('table refresh feedback', () => {
  it('leaves the first load to the table without adding a second indicator', () => {
    const { loading, html } = renderTable(true, true)
    expect(loading).toBe(true)
    expect(html).not.toContain('refresh-progress')
    expect(html).toContain('aria-busy="true"')
    expect(html).toContain('disabled=""')
  })

  it('keeps current results available while refreshing, with just one progress line', () => {
    const { loading, html } = renderTable(true, false)
    expect(loading).toBe(false)
    expect(html).toContain('表格内容')
    expect(html.match(/refresh-progress/g)).toHaveLength(1)
    expect(html).not.toContain('inert=')
    expect(html).toContain('disabled=""')
  })

  it('blocks stale results while switching a filter, and enables refresh again when idle', () => {
    expect(renderTable(true, false, true).html).toContain('inert=""')
    const { html } = renderTable(false, false)
    expect(html).toContain('aria-busy="false"')
    expect(html).not.toMatch(/refresh-progress|disabled=|inert=/)
  })
})
