import { theme, type ThemeConfig } from 'antd'
import { useEffect, useLayoutEffect, useState } from 'react'

const storageKey = 'dashboard.appearance.v1'
// The dark workspace does not inherit the root ConfigProvider's sizing.
export const loadingTheme = {
  Spin: { dotSizeSM: 16, dotSize: 22, dotSizeLG: 28 },
  Button: { opacityLoading: 0.92 },
}

export const palette = [
  { key: 'blue', title: '昇腾蓝', color: '#1668dc', actionColor: '#2574f5' },
  { key: 'indigo', title: '科技靛', color: '#4f6bed', actionColor: '#5874f5' },
  { key: 'violet', title: '紫罗兰', color: '#7c4dff', actionColor: '#885cff' },
  { key: 'rose', title: '昇腾红', color: '#e02e3d', actionColor: '#e83d4c' },
  { key: 'orange', title: '琥珀金', color: '#d97b00', actionColor: '#e5880b' },
  { key: 'slate', title: '石墨灰', color: '#475569', actionColor: '#526278' },
]

/** Seamless migration map for users who saved pre-v2 accent hexes in localStorage. */
const LEGACY_ACCENT_MAP: Record<string, string> = {
  '#1163d8': '#1668dc',
  '#4c51cf': '#4f6bed',
  '#7942ce': '#7c4dff',
  '#bb3069': '#e02e3d',
  '#b34c12': '#d97b00',
  '#485c78': '#475569',
}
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
    const rawColor = typeof saved?.colorPrimary === 'string'
      ? (LEGACY_ACCENT_MAP[saved.colorPrimary.toLowerCase()] ?? saved.colorPrimary)
      : undefined
    return {
      navTheme: saved?.navTheme === 'realDark' ? 'realDark' : 'light',
      colorPrimary: palette.find(item => item.color === rawColor)?.color ?? defaults.colorPrimary,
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
    // Only touch --accent-base / --action-base when the accent color actually changed.
    const root = document.documentElement
    const actionColor = palette.find(item => item.color === colorPrimary)?.actionColor ?? palette[0].actionColor
    if (root.style.getPropertyValue('--accent-base').trim() !== colorPrimary) {
      root.style.setProperty('--accent-base', colorPrimary)
    }
    if (root.style.getPropertyValue('--action-base').trim() !== actionColor) {
      root.style.setProperty('--action-base', actionColor)
    }
  }, [colorPrimary])

  useLayoutEffect(() => {
    return () => {
      const root = document.documentElement
      delete root.dataset.workspaceTheme
      root.style.removeProperty('--accent-base')
      root.style.removeProperty('--action-base')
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
  const lightColors = dark
    ? theme.getDesignToken({ token: { colorPrimary } })
    : colors
  // Filled buttons need a saturated accent, but text on dark glass needs a lighter tint.
  // AntD derives a palette from this value, so it must be a concrete color, not a CSS var().
  const foreground = dark
    ? lightColors.colorPrimaryBorder
    : colors.colorPrimaryText
  return {
    inherit: !dark,
    algorithm,
    token: {
      colorPrimary,
      // Decouple semantic info blue from the user accent so rose/orange accents
      // never make informational alerts or processing indicators read as errors.
      colorInfo: dark ? '#5da0ff' : '#1668dc',
      colorSuccess: dark ? '#34d399' : '#0e9f64',
      colorWarning: dark ? '#fbbf24' : '#d97b00',
      colorError: dark ? '#fb6473' : '#e02e3d',
      colorLink: foreground,
      ...(dark && {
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
        controlHeight: 32,
        controlHeightSM: 28,
        controlHeightLG: 40,
        paddingInline: 14,
        paddingInlineSM: 10,
        paddingInlineLG: 18,
        contentFontSize: 13,
        contentFontSizeSM: 12,
        contentFontSizeLG: 14,
        contentLineHeight: 1.385,
        contentLineHeightSM: 1.333,
        contentLineHeightLG: 1.429,
        onlyIconSize: 15,
        onlyIconSizeSM: 14,
        onlyIconSizeLG: 17,
        iconGap: 6,
        fontWeight: 400,
        borderRadius: 8,
        borderRadiusSM: 6,
        borderRadiusLG: 10,
        primaryShadow: 'var(--action-shadow)',
        defaultShadow: 'var(--control-shadow)',
        dangerShadow: 'var(--action-danger-shadow)',
        defaultBg: dark ? '#253650' : '#ffffff',
        defaultBorderColor: dark ? 'rgba(255, 255, 255, 0.17)' : '#cfdbe9',
        defaultColor: dark ? '#e4edf9' : '#12233f',
        defaultHoverBg: dark ? '#2e4363' : '#f2f6fc',
        defaultHoverBorderColor: dark ? 'rgba(255, 255, 255, 0.28)' : '#a8bdd8',
        defaultHoverColor: dark ? '#f5f9ff' : '#12233f',
        defaultActiveBg: dark ? '#1e2d43' : '#edf2f8',
        defaultActiveBorderColor: dark ? 'rgba(255, 255, 255, 0.22)' : '#94aecf',
        defaultActiveColor: dark ? '#f5f9ff' : '#12233f',
        textTextColor: dark ? '#c1cfe5' : '#415575',
        textTextHoverColor: dark ? '#eef4ff' : '#12233f',
        textTextActiveColor: dark ? '#eef4ff' : '#12233f',
        textHoverBg: dark ? 'rgba(255, 255, 255, 0.07)' : '#f2f6fc',
        colorBgTextActive: dark ? 'rgba(255, 255, 255, 0.11)' : '#edf2f8',
        colorLink: dark ? foreground : lightColors.colorPrimaryTextActive,
        colorLinkHover: dark ? '#e2edff' : colorPrimary,
        colorLinkActive: dark ? lightColors.colorPrimaryTextHover : lightColors.colorPrimaryTextActive,
        linkHoverBg: 'transparent',
        borderColorDisabled: dark ? 'rgba(255, 255, 255, 0.09)' : '#e2e9f2',
        colorBgContainerDisabled: dark ? 'rgba(255, 255, 255, 0.045)' : '#edf2f8',
        colorTextDisabled: dark ? '#667a99' : '#5f718b',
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
