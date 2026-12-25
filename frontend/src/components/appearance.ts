import { theme, type ThemeConfig } from 'antd'
import { useLayoutEffect, useState } from 'react'

const storageKey = 'dashboard.appearance.v1'
export const palette = [
  { key: 'blue', title: '海蓝', color: '#1163d8' },
  { key: 'indigo', title: '靛蓝', color: '#4c51cf' },
  { key: 'violet', title: '紫罗兰', color: '#7942ce' },
  { key: 'rose', title: '玫红', color: '#bb3069' },
  { key: 'orange', title: '琥珀', color: '#b34c12' },
  { key: 'slate', title: '石墨', color: '#485c78' },
]
export const widths = [
  { label: '紧凑', value: 208 },
  { label: '标准', value: 232 },
  { label: '宽松', value: 264 },
]

export interface Appearance {
  navTheme: 'light' | 'realDark'
  colorPrimary: string
  siderWidth: number
}

export const defaults: Appearance = {
  navTheme: 'light',
  colorPrimary: palette[0].color,
  siderWidth: 232,
}

export function readAppearance(raw: string | null): Appearance {
  if (!raw) return defaults
  try {
    const saved = JSON.parse(raw)
    return {
      navTheme: saved?.navTheme === 'realDark' ? 'realDark' : 'light',
      colorPrimary: palette.find(item => item.color === saved?.colorPrimary)?.color ?? defaults.colorPrimary,
      siderWidth: widths.find(item => item.value === saved?.siderWidth)?.value ?? defaults.siderWidth,
    }
  } catch {
    return defaults
  }
}

export function useAppearance() {
  const [settings, setSettings] = useState(() => {
    try {
      return readAppearance(localStorage.getItem(storageKey))
    } catch {
      return defaults
    }
  })
  useLayoutEffect(() => {
    // Portalled dropdowns and drawers also need the workspace palette.
    const root = document.documentElement
    root.dataset.workspaceTheme = settings.navTheme
    root.style.setProperty('--accent-base', settings.colorPrimary)
    try {
      localStorage.setItem(storageKey, JSON.stringify(settings))
    } catch {
      // In restricted browsers settings still apply for this session.
    }
    return () => {
      delete root.dataset.workspaceTheme
      root.style.removeProperty('--accent-base')
    }
  }, [settings])
  return [settings, setSettings] as const
}

export function workspaceTheme({ navTheme, colorPrimary }: Appearance): ThemeConfig {
  const dark = navTheme === 'realDark'
  const algorithm = dark ? theme.darkAlgorithm : theme.defaultAlgorithm
  const colors = theme.getDesignToken({ algorithm, token: { colorPrimary } })
  // Filled buttons need a saturated accent, but text on dark glass needs a lighter tint.
  // AntD derives a palette from this value, so it must be a concrete color, not a CSS var().
  const foreground = dark
    ? theme.getDesignToken({ token: { colorPrimary } }).colorPrimaryBorder
    : colors.colorPrimaryText
  return {
    inherit: !dark,
    algorithm,
    token: {
      colorPrimary, colorInfo: colorPrimary, colorLink: foreground,
      ...(dark && {
        colorBgContainer: '#1b293e', colorBgElevated: '#223149',
        colorBorder: '#485a74', colorBorderSecondary: '#32425a',
        colorTextPlaceholder: '#98abc6', colorTextDisabled: '#8294af',
        colorPrimaryText: foreground, colorPrimaryTextHover: '#e2edff',
        colorLinkHover: '#e2edff', colorLinkActive: foreground,
      }),
      controlOutline: colors.colorPrimaryBgHover,
      fontFamily: 'var(--font-primary)', fontWeightStrong: 600, fontSizeHeading3: 24,
      controlHeight: 38, borderRadius: 10, borderRadiusLG: 16,
    },
    components: {
      Card: { headerBg: 'transparent', headerFontSize: 15 },
      Menu: {
        itemMarginInline: 0, iconSize: 17, subMenuItemBg: 'transparent',
        itemSelectedColor: foreground, itemSelectedBg: colors.colorPrimaryBg,
        itemHoverBg: colors.colorPrimaryBg, itemHoverColor: foreground,
      },
      Table: { rowSelectedBg: colors.colorPrimaryBg, rowSelectedHoverBg: colors.colorPrimaryBgHover },
      Select: { optionSelectedBg: colors.colorPrimaryBg, optionSelectedColor: foreground },
      DatePicker: { cellHoverBg: colors.colorPrimaryBg },
      Segmented: { itemSelectedColor: foreground },
      Pagination: { itemActiveBg: colors.colorPrimaryBg },
    },
  }
}
