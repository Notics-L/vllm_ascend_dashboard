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

  it('migrates legacy v1 accent hexes seamlessly to the Ascend Tech palette', () => {
    expect(readAppearance(JSON.stringify({ navTheme: 'light', colorPrimary: '#1163d8', siderWidth: 232 }))).toEqual({
      navTheme: 'light',
      colorPrimary: '#1668dc',
      siderWidth: 232,
    })
    expect(readAppearance(JSON.stringify({ navTheme: 'realDark', colorPrimary: '#bb3069', siderWidth: 208 }))).toEqual({
      navTheme: 'realDark',
      colorPrimary: '#e02e3d',
      siderWidth: 208,
    })
  })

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

  it('configures canonical 3-tier Button component tokens across Light and realDark themes', () => {
    const lightTheme = workspaceTheme({ navTheme: 'light', colorPrimary: palette[0].color, siderWidth: 232 })
    const darkTheme = workspaceTheme({ navTheme: 'realDark', colorPrimary: palette[0].color, siderWidth: 232 })

    for (const current of [lightTheme, darkTheme]) {
      const btn = current.components?.Button
      expect(btn?.controlHeight).toBe(32)
      expect(btn?.controlHeightSM).toBe(28)
      expect(btn?.controlHeightLG).toBe(40)
      expect(btn?.paddingInline).toBe(14)
      expect(btn?.paddingInlineSM).toBe(10)
      expect(btn?.paddingInlineLG).toBe(18)
      expect(btn?.contentFontSize).toBe(13)
      expect(btn?.contentFontSizeSM).toBe(12)
      expect(btn?.contentFontSizeLG).toBe(14)
      expect(btn?.onlyIconSize).toBe(15)
      expect(btn?.onlyIconSizeSM).toBe(14)
      expect(btn?.onlyIconSizeLG).toBe(17)
      expect(btn?.iconGap).toBe(6)
      expect(btn?.fontWeight).toBe(400)
      expect(btn?.borderRadius).toBe(8)
      expect(btn?.borderRadiusSM).toBe(6)
      expect(btn?.borderRadiusLG).toBe(10)
    }

    expect(lightTheme.components?.Button?.defaultBg).toBe('#ffffff')
    expect(lightTheme.components?.Button?.defaultBorderColor).toBe('#cfdbe9')
    expect(darkTheme.components?.Button?.defaultBg).toBe('#253650')
    expect(darkTheme.components?.Button?.defaultBorderColor).toBe('rgba(255, 255, 255, 0.17)')
  })
})
