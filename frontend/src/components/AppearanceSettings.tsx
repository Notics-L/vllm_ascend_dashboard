import { useEffect, useId, useRef, useState, type KeyboardEvent } from 'react'
import { CheckOutlined, ReloadOutlined, SettingOutlined } from '@ant-design/icons'
import { Button, Drawer, Segmented, Tooltip } from 'antd'
import { defaults, palette, widths, type Appearance } from './appearance'
import { OPEN_APPEARANCE_SETTINGS_EVENT, TOGGLE_THEME_EVENT } from './commandShortcuts'
import './AppearanceSettings.css'

interface Props {
  settings: Appearance
  onChange: (settings: Appearance) => void
}

const TOOLTIP_STYLES = {
  root: { pointerEvents: 'none' as const },
}

const THEME_OPTIONS: ReadonlyArray<{
  value: Appearance['navTheme']
  label: string
}> = [
  { value: 'light', label: '亮色风格' },
  { value: 'realDark', label: '暗黑风格' },
]

export default function AppearanceSettings({ settings, onChange }: Props) {
  const [open, setOpen] = useState(false)
  const themeHeadingId = useId()
  const colorHeadingId = useId()
  const widthHeadingId = useId()
  const themeRefs = useRef<Array<HTMLButtonElement | null>>([])
  const colorRefs = useRef<Array<HTMLButtonElement | null>>([])
  const latestRef = useRef({ settings, onChange })
  latestRef.current = { settings, onChange }

  useEffect(() => {
    const handleOpen = () => setOpen(true)
    const handleToggleTheme = () => {
      const { settings: current, onChange: update } = latestRef.current
      update({
        ...current,
        navTheme: current.navTheme === 'realDark' ? 'light' : 'realDark',
      })
    }
    window.addEventListener(OPEN_APPEARANCE_SETTINGS_EVENT, handleOpen)
    window.addEventListener(TOGGLE_THEME_EVENT, handleToggleTheme)
    return () => {
      window.removeEventListener(OPEN_APPEARANCE_SETTINGS_EVENT, handleOpen)
      window.removeEventListener(TOGGLE_THEME_EVENT, handleToggleTheme)
    }
  }, [])

  const handleThemeKeyDown = (event: KeyboardEvent<HTMLButtonElement>, index: number) => {
    let nextIndex: number | null = null
    if (event.key === 'ArrowRight' || event.key === 'ArrowDown') {
      nextIndex = (index + 1) % THEME_OPTIONS.length
    } else if (event.key === 'ArrowLeft' || event.key === 'ArrowUp') {
      nextIndex = (index - 1 + THEME_OPTIONS.length) % THEME_OPTIONS.length
    }
    if (nextIndex === null) return
    event.preventDefault()
    const nextTheme = THEME_OPTIONS[nextIndex].value
    if (settings.navTheme !== nextTheme) {
      onChange({ ...settings, navTheme: nextTheme })
    }
    themeRefs.current[nextIndex]?.focus()
  }

  const handleColorKeyDown = (event: KeyboardEvent<HTMLButtonElement>, index: number) => {
    let nextIndex: number | null = null
    if (event.key === 'ArrowRight' || event.key === 'ArrowDown') {
      nextIndex = (index + 1) % palette.length
    } else if (event.key === 'ArrowLeft' || event.key === 'ArrowUp') {
      nextIndex = (index - 1 + palette.length) % palette.length
    }
    if (nextIndex === null) return
    event.preventDefault()
    const nextColor = palette[nextIndex].color
    if (settings.colorPrimary !== nextColor) {
      onChange({ ...settings, colorPrimary: nextColor })
    }
    colorRefs.current[nextIndex]?.focus()
  }

  return (
    <div className="appearance-control">
      <Tooltip title="外观设置" placement="bottom" styles={TOOLTIP_STYLES}>
        <Button
          className="header-action-button appearance-button"
          icon={<SettingOutlined />}
          shape="circle"
          aria-label="外观设置"
          aria-haspopup="dialog"
          aria-expanded={open}
          onClick={() => setOpen(true)}
        />
      </Tooltip>
      <Drawer
        title="界面外观"
        placement="right"
        width={310}
        open={open}
        onClose={() => setOpen(false)}
        closable
        rootClassName="appearance-drawer"
        footer={(
          <Button block icon={<ReloadOutlined />} onClick={() => onChange(defaults)}>
            恢复默认
          </Button>
        )}
      >
        <div className="appearance-panel">
          <section className="appearance-section" aria-labelledby={themeHeadingId}>
            <h3 id={themeHeadingId} className="appearance-section-title">整体风格</h3>
            <div className="appearance-theme-group" role="radiogroup" aria-label="整体风格">
              {THEME_OPTIONS.map((option, index) => {
                const selected = settings.navTheme === option.value
                return (
                  <button
                    key={option.value}
                    ref={node => { themeRefs.current[index] = node }}
                    type="button"
                    role="radio"
                    aria-checked={selected}
                    aria-label={option.label}
                    className={selected ? 'appearance-theme-card is-selected' : 'appearance-theme-card'}
                    onClick={() => {
                      if (!selected) {
                        onChange({ ...settings, navTheme: option.value })
                      }
                    }}
                    onKeyDown={event => handleThemeKeyDown(event, index)}
                  >
                    <span className="appearance-theme-preview" data-preview={option.value} aria-hidden="true">
                      <span className="appearance-theme-preview-header" />
                      <span className="appearance-theme-preview-sider">
                        <span className="appearance-theme-preview-accent" />
                      </span>
                      <span className="appearance-theme-preview-content">
                        <span className="appearance-theme-preview-block" />
                        <span className="appearance-theme-preview-block is-short" />
                      </span>
                      {selected && (
                        <span className="appearance-theme-check">
                          <CheckOutlined />
                        </span>
                      )}
                    </span>
                    <span className="appearance-theme-label">{option.label}</span>
                  </button>
                )
              })}
            </div>
          </section>

          <section className="appearance-section" aria-labelledby={colorHeadingId}>
            <h3 id={colorHeadingId} className="appearance-section-title">主题色</h3>
            <div className="appearance-color-group" role="radiogroup" aria-label="主题色">
              {palette.map((item, index) => {
                const selected = settings.colorPrimary === item.color
                return (
                  <Tooltip key={item.key} title={item.title} placement="bottom" styles={TOOLTIP_STYLES}>
                    <button
                      ref={node => { colorRefs.current[index] = node }}
                      type="button"
                      role="radio"
                      aria-checked={selected}
                      aria-label={item.title}
                      className={selected ? 'appearance-color-swatch is-selected' : 'appearance-color-swatch'}
                      style={{ backgroundColor: item.color }}
                      onClick={() => {
                        if (!selected) {
                          onChange({ ...settings, colorPrimary: item.color })
                        }
                      }}
                      onKeyDown={event => handleColorKeyDown(event, index)}
                    >
                      {selected && <CheckOutlined className="appearance-color-check" aria-hidden="true" />}
                    </button>
                  </Tooltip>
                )
              })}
            </div>
          </section>

          <section className="appearance-section appearance-width" aria-labelledby={widthHeadingId}>
            <h3 id={widthHeadingId} className="appearance-section-title">侧边栏宽度</h3>
            <Segmented
              block
              aria-label="侧边栏宽度"
              options={widths}
              value={settings.siderWidth}
              onChange={siderWidth => onChange({ ...settings, siderWidth })}
            />
          </section>
        </div>
      </Drawer>
    </div>
  )
}
