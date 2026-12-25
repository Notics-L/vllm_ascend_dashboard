import { ConfigProvider, Spin } from 'antd'
import { renderToStaticMarkup } from 'react-dom/server'
import { describe, expect, it } from 'vitest'
import { LoadingRing, LoadingState } from './LoadingFeedback'

describe('loading feedback', () => {
  it('keeps long-task text and the accessible status outside the decorative ring', () => {
    const html = renderToStaticMarkup(<LoadingState label="正在汇总日志" detail="无需重复提交" />)
    expect(html).toContain('role="status"')
    expect(html).toContain('正在汇总日志')
    expect(html).toContain('无需重复提交')
    expect(html).toContain('aria-hidden="true"')
    expect(renderToStaticMarkup(<LoadingState />)).toContain('aria-label="正在加载"')
  })

  it('preserves Ant Spin sizing and positioning, including nested spinners', () => {
    const html = renderToStaticMarkup(
      <ConfigProvider spin={{ indicator: <LoadingRing /> }}>
        <Spin size="small"><div>内容</div></Spin>
      </ConfigProvider>,
    )
    expect(html).toContain('ant-spin-sm')
    expect(html).toContain('loading-ring ant-spin-dot')
    expect(html).toContain('loading-ring-turn')
    expect(html).not.toContain('ant-spin-dot-item')
  })

  it('does not rotate a determinate indicator', () => {
    const html = renderToStaticMarkup(<LoadingRing percent={42} />)
    expect(html).toContain('stroke-dasharray="42 100"')
    expect(html).not.toContain('loading-ring-turn')
  })
})
