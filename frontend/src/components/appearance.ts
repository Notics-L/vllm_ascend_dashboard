import { theme, type ThemeConfig } from 'antd'
import { useEffect, useLayoutEffect, useState } from 'react'

const storageKey = 'dashboard.appearance.v1'
// The dark workspace does not inherit the root ConfigProvider's sizing.
export const loadingTheme = {
  Spin: { dotSizeSM: 16, dotSize: 22, dotSizeLG: 28 },
  Button: { opacityLoading: 0.92 },
}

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

  const { navTheme, colorPrimary } = settings

  useLayoutEffect(() => {
    // Portalled dropdowns and drawers also need the workspace theme.
    const root = document.documentElement
    if (root.dataset.workspaceTheme !== navTheme) {
      root.dataset.workspaceTheme = navTheme
    }
  }, [navTheme])

  useLayoutEffect(() => {
    // Only touch --accent-base when the accent color actually changed.
    const root = document.documentElement
    if (root.style.getPropertyValue('--accent-base').trim() !== colorPrimary) {
      root.style.setProperty('--accent-base', colorPrimary)
    }
  }, [colorPrimary])

  useLayoutEffect(() => {
    return () => {
      const root = document.documentElement
      delete root.dataset.workspaceTheme
      root.style.removeProperty('--accent-base')
    }
  }, [])

  useEffect(() => {
    try {
      localStorage.setItem(storageKey, JSON.stringify(settings))
    } catch {
      // In restricted browsers settings still apply for this session.
    }
  }, [settings])

  return [settings, setSettings] as const
}

export function workspaceTheme({
  navTheme,
  colorPrimary,
}: Pick<Appearance, 'navTheme' | 'colorPrimary'> & Partial<Pick<Appearance, 'siderWidth'>>): ThemeConfig {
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
      colorPrimary,
      // Decouple semantic info blue from the user accent so rose/orange accents
      // never make informational alerts or processing indicators read as errors.
      colorInfo: dark ? '#6aa6f8' : '#1163d8',
      colorLink: foreground,
      ...(dark && {
        colorSuccess: '#42cca8',
        colorWarning: '#f2b15c',
        colorError: '#f27885',
        colorText: '#eef4ff',
        colorTextSecondary: '#c1cfe5',
        colorTextTertiary: '#93a6c4',
        colorTextPlaceholder: '#7d92b3',
        colorTextDisabled: '#667a99',
        colorBgLayout: '#0f1624',
        colorBgContainer: '#192538',
        colorBgElevated: '#22324b',
        colorFillAlter: '#1f2e45',
        colorFillTertiary: 'rgba(255, 255, 255, 0.06)',
        colorFillQuaternary: 'rgba(255, 255, 255, 0.035)',
        colorBorder: '#364966',
        colorBorderSecondary: '#273852',
        colorPrimaryText: foreground,
        colorPrimaryTextHover: '#e2edff',
        colorLinkHover: '#e2edff',
        colorLinkActive: foreground,
        boxShadowSecondary:
          '0 0 0 1px rgba(255, 255, 255, 0.08), 0 14px 36px rgba(2, 6, 16, 0.52), 0 4px 12px rgba(2, 6, 16, 0.34)',
      }),
      controlOutline: colors.colorPrimaryBgHover,
      fontFamily: 'var(--font-primary)',
      fontWeightStrong: 600,
      fontSizeHeading3: 20,
      controlHeight: 36,
      controlHeightSM: 28,
      borderRadius: 8,
      borderRadiusSM: 6,
      borderRadiusLG: 12,
      borderRadiusXS: 6,
    },
    components: {
      Spin: loadingTheme.Spin,
      Button: {
        ...loadingTheme.Button,
        fontWeight: 600,
        primaryShadow: 'var(--action-shadow)',
        borderRadius: 8,
        borderRadiusSM: 6,
        ...(dark && {
          defaultBg: '#253650',
          defaultBorderColor: '#3f5575',
          defaultColor: '#e4edf9',
          defaultHoverBg: '#2e4363',
          defaultHoverBorderColor: '#58749c',
          defaultHoverColor: '#f5f9ff',
        }),
      },
      Input: {
        ...(dark && {
          activeBg: '#19263a',
          hoverBg: '#1d2b42',
          hoverBorderColor: '#4d678f',
          activeShadow: `0 0 0 3px ${colors.colorPrimaryBgHover}`,
        }),
      },
      Card: {
        headerBg: 'transparent',
        headerFontSize: 15,
        headerHeight: 48,
        headerHeightSM: 40,
        bodyPadding: 20,
        bodyPaddingSM: 14,
        actionsBg: 'transparent',
      },
      Statistic: { titleFontSize: 13, contentFontSize: 24 },
      Tag: {
        borderRadiusSM: 6,
        ...(dark && {
          defaultBg: 'rgba(255, 255, 255, 0.075)',
          defaultColor: '#c1cfe5',
        }),
      },
      Menu: {
        itemBorderRadius: 8,
        itemHeight: 36,
        itemMarginInline: 0,
        itemMarginBlock: 2,
        iconSize: 17,
        subMenuItemBg: 'transparent',
        itemSelectedColor: foreground,
        itemSelectedBg: colors.colorPrimaryBg,
        itemHoverBg: colors.colorPrimaryBg,
        itemHoverColor: foreground,
      },
      Table: {
        rowSelectedBg: colors.colorPrimaryBg,
        rowSelectedHoverBg: colors.colorPrimaryBgHover,
        cellPaddingBlock: 11,
        cellPaddingBlockSM: 8,
        headerSplitColor: 'transparent',
        ...(dark && {
          headerBg: '#1d2b40',
          headerColor: '#b7c7e0',
          rowHoverBg: 'rgba(255, 255, 255, 0.038)',
          borderColor: '#263650',
          footerBg: '#172336',
        }),
      },
      Select: {
        optionSelectedBg: colors.colorPrimaryBg,
        optionSelectedColor: foreground,
        optionPadding: '7px 12px',
        ...(dark && {
          optionActiveBg: 'rgba(255, 255, 255, 0.06)',
        }),
      },
      DatePicker: { cellHoverBg: colors.colorPrimaryBg },
      Segmented: {
        itemSelectedColor: foreground,
        trackPadding: 3,
        ...(dark && {
          trackBg: '#141f31',
          itemSelectedBg: '#243550',
          itemColor: '#a6b7d4',
          itemHoverColor: '#eef4ff',
        }),
      },
      Tabs: {
        horizontalItemGutter: 24,
        ...(dark && { cardBg: '#182436' }),
      },
      Pagination: { itemActiveBg: colors.colorPrimaryBg },
      Modal: {
        borderRadiusLG: 12,
        headerBg: 'transparent',
        footerBg: 'transparent',
        ...(dark && { contentBg: '#22324b' }),
      },
      Drawer: { footerPaddingBlock: 14, footerPaddingInline: 24 },
      Tooltip: {
        borderRadius: 8,
        ...(dark && { colorBgSpotlight: '#273954' }),
      },
      Alert: { borderRadiusLG: 10, defaultPadding: '10px 14px' },
      Descriptions: {
        ...(dark && { labelBg: '#1d2b40' }),
      },
    },
  }
}
