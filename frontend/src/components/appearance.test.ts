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

  it('decouples semantic colorInfo from custom brand accent and enforces density tokens', () => {
    const rose = palette.find(item => item.key === 'rose')!.color
    const lightTheme = workspaceTheme({ navTheme: 'light', colorPrimary: rose, siderWidth: 232 })
    const darkTheme = workspaceTheme({ navTheme: 'realDark', colorPrimary: rose, siderWidth: 232 })

    expect(lightTheme.token?.colorPrimary).toBe(rose)
    expect(lightTheme.token?.colorInfo).not.toBe(rose)
    expect(darkTheme.token?.colorPrimary).toBe(rose)
    expect(darkTheme.token?.colorInfo).not.toBe(rose)
    expect(lightTheme.token?.controlHeight).toBe(36)
    expect(darkTheme.token?.controlHeight).toBe(36)
    expect(lightTheme.token?.borderRadiusLG).toBe(12)
    expect(darkTheme.token?.borderRadiusLG).toBe(12)
  })
})
