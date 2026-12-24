import { describe, expect, it } from 'vitest'
import { defaults, palette, readAppearance, workspaceTheme } from './appearance'

describe('workspace appearance', () => {
  it('restores only supported appearance settings', () => {
    const next = { navTheme: 'realDark', colorPrimary: palette[2].color, siderWidth: 208 }
    expect(readAppearance(JSON.stringify({ ...next, layout: 'top' }))).toEqual(next)
    expect(workspaceTheme(readAppearance(JSON.stringify(next))).token?.colorPrimary).toBe(next.colorPrimary)
  })

  it.each([null, '{', 'null', '{"colorPrimary":"invalid","navTheme":"unknown","siderWidth":0}'])(
    'falls back to usable defaults for %s', raw => expect(readAppearance(raw)).toEqual(defaults),
  )
})
